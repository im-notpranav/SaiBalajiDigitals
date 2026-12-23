import { beforeAll, describe, expect, it } from "vitest";
import { as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, testBill, uniq } from "./helpers";

/**
 * Change list 2026-12-22, Cost Control: a bank is picked before a payment is approved, a bank
 * added by Cost Control waits for the Admin, and what was spent is settled before closing.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, ccm: U, csm: U, accounts: U;

beforeAll(async () => {
  [admin, ccm, csm, accounts] = [await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("CSM"), await makeUser("ACCOUNTS")];
  await onlyActiveCcm(ccm);
});

// Made-up details, for tests only.
const details = (over: object = {}) => ({ account_name: "Test Account", account_number: "000000000001", bank_name: "Test Bank", ifsc: "TEST0000001", short_name: uniq("Bank "), ...over });

describe("banks", () => {
  it("one from Cost Control waits for the Admin and shows only its short name", async () => {
    const made = await as(ccm).post("/api/banks").send(details());
    expect(made.status).toBe(201);
    expect(made.body.bank).toMatchObject({ status: "PENDING" });
    expect(made.body.bank).not.toHaveProperty("account_number");
    expect((await as(ccm).post(`/api/banks/${made.body.bank.id}/approve`).send({})).status).toBe(403);
    expect(await prisma.notification.count({ where: { user_id: admin.id, link: { startsWith: "banks/" } } })).toBeGreaterThan(0);

    expect((await as(admin).post(`/api/banks/${made.body.bank.id}/approve`).send({})).body.bank.status).toBe("ACTIVE");
    const list = await as(ccm).get("/api/banks");
    const mine = list.body.banks.find((b: any) => b.id === made.body.bank.id);
    expect(mine.status).toBe("ACTIVE");
    expect(JSON.stringify(list.body)).not.toContain("000000000001");
    expect((await as(admin).get("/api/banks")).body.banks.find((b: any) => b.id === mine.id).account_number).toBe("000000000001");
  });

  it("checks the details, refuses a repeated short name, and is closed to others", async () => {
    expect((await as(admin).post("/api/banks").send(details({ ifsc: "NOPE" }))).status).toBe(400);
    expect((await as(admin).post("/api/banks").send(details({ account_number: "12AB" }))).status).toBe(400);
    const name = uniq("Same ");
    expect((await as(admin).post("/api/banks").send(details({ short_name: name }))).body.bank.status).toBe("ACTIVE");
    expect((await as(admin).post("/api/banks").send(details({ short_name: name.toUpperCase() }))).status).toBe(409);
    for (const u of [csm, accounts]) expect((await as(u).get("/api/banks")).status).toBe(403);
  });
});

async function raise(bill: boolean, amount = 500) {
  const { order } = await makeOrder(csm);
  const res = await as(csm).post("/api/payment-requests").send({ upi_method: "UPI_ID", upi_id: "test@okaxis", purpose: "Site work", order_id: order.id, amount, bill_details_required: bill, ...(bill ? {} : { bill: testBill() }), idempotency_key: uniq("idem-key-") });
  expect(res.status).toBe(201);
  return { id: res.body.request.id as number, orderId: order.id };
}
const step = (u: U, id: number, path: string, body: object = {}) => as(u).post(`/api/payment-requests/${id}/${path}`).send(body);

describe("approving and closing a payment", () => {
  it("needs a bank in use before Cost Control approves", async () => {
    const { id } = await raise(true);
    expect((await step(ccm, id, "approve")).status).toBe(400);
    const waiting = await as(ccm).post("/api/banks").send(details());
    expect((await step(ccm, id, "approve", { bank_id: waiting.body.bank.id })).status).toBe(409);
    const bank = await makeBank();
    const ok = await step(ccm, id, "approve", { bank_id: bank.id });
    expect(ok.status).toBe(200);
    expect(ok.body.request.bank).toEqual({ id: bank.id, short_name: bank.short_name });
    expect(ok.body.request.approved_by.id).toBe(ccm.id);
    // The requester is not told which account paid.
    expect((await as(csm).get(`/api/payment-requests/${id}`)).body.request).not.toHaveProperty("bank");
  });

  it("closes once the expenses are accepted and the balance is settled", async () => {
    const { id, orderId } = await raise(true);
    const bank = await makeBank();
    expect((await step(csm, id, "expense", { amount: 100 })).status).toBe(409);
    await step(ccm, id, "approve", { bank_id: bank.id });
    await step(ccm, id, "mark-paid");
    await prisma.paymentAttachment.create({ data: { request_id: id, order_id: orderId, kind: "BILL", original_name: "b.pdf", mime: "application/pdf", size_bytes: 1, sha256: uniq("s"), uploaded_by: csm.id } });

    expect((await step(ccm, id, "close")).body.message).toMatch(/not entered the expenses/);
    expect((await step(ccm, id, "expense", { amount: 100 })).status).toBe(403);
    expect((await step(csm, id, "expense", { amount: 420, note: "Two trips" })).body.request.expense).toMatchObject({ amount: 420, balance: 80, can_send: true });
    expect((await step(ccm, id, "close")).status).toBe(409);
    expect((await step(ccm, id, "expense/return")).status).toBe(400);
    expect((await step(ccm, id, "expense/return", { note: "One bill is missing" })).status).toBe(200);
    expect((await step(ccm, id, "expense/accept")).status).toBe(409);
    await step(csm, id, "expense", { amount: 450 });
    expect((await step(csm, id, "expense/accept")).status).toBe(403);
    expect((await step(ccm, id, "expense/accept")).status).toBe(200);
    expect((await step(csm, id, "expense", { amount: 1 })).status).toBe(409);

    expect((await step(ccm, id, "close")).body.message).toMatch(/₹50 balance/);
    const closed = await step(ccm, id, "close", { balance_note: "Returned in cash" });
    expect(closed.status).toBe(200);
    expect(closed.body.request).toMatchObject({ status: "CLOSED", expense: { balance: 50, balance_note: "Returned in cash" } });
  });

  it("closes a request that needs no details without expenses", async () => {
    const { id } = await raise(false);
    await step(admin, id, "approve");
    await step(ccm, id, "approve", { bank_id: (await makeBank()).id });
    // Paying it finishes it (2026-12-23).
    expect((await step(ccm, id, "mark-paid")).body.request.status).toBe("CLOSED");
  });
});
