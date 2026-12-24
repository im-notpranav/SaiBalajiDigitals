import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { READY_TITLE, REMIND_TITLE, sendBankReminders } from "../../src/services/bank-reminders";
import { as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, uniq } from "./helpers";

/**
 * Bank balances (owner, 2026-12-24): typed in by Cost Control, moved by every payment, extra
 * payment and return; and the 2,000 paid, 500 returned request that costs 1,500.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, ccm: U, csm: U, accounts: U, head: U;

beforeAll(async () => {
  [admin, ccm, csm, accounts, head] = [await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("OPERATIONS_HEAD")];
  await onlyActiveCcm(ccm);
});

const setTo = (u: U, bank_id: number, balance: number) => as(u).put("/api/banks/balances").send({ balances: [{ bank_id, balance }] });
const balanceOf = async (id: number) => Number((await prisma.bankAccount.findUniqueOrThrow({ where: { id } })).balance);
const step = (u: U, id: number, path: string, body: object = {}) => as(u).post(`/api/payment-requests/${id}/${path}`).send(body);
const key = () => uniq("idem-key-");

/** A request that needs details, approved from `bankId` and ready to pay. */
async function approved(amount: number, bankId: number) {
  // A new CSM each time: several paid requests without bills would block one from asking again.
  csm = await makeUser("CSM");
  const { order } = await makeOrder(csm);
  const made = await as(csm).post("/api/payment-requests").send({ upi_method: "UPI_ID", upi_id: "test@okaxis", purpose: "Site work", order_id: order.id, amount, bill_details_required: true, idempotency_key: key() });
  expect(made.status).toBe(201);
  const id = made.body.request.id as number;
  expect((await step(ccm, id, "approve", { bank_id: bankId })).status).toBe(200);
  return { id, orderId: order.id };
}

describe("the balance of a bank", () => {
  it("is typed in, raised by money that came in, and kept with its history", async () => {
    const bank = await makeBank();
    expect((await as(ccm).post(`/api/banks/${bank.id}/money-in`).send({ amount: 5, idempotency_key: key() })).status).toBe(409);
    const set = await setTo(ccm, bank.id, 50_000.5);
    expect(set.body.banks.find((b: any) => b.id === bank.id)).toMatchObject({ balance: 50_000.5, updated_today: true, balance_set_by: { id: ccm.id } });

    // The same click twice adds it once.
    const again = { amount: 10_000, note: "Client paid", idempotency_key: key() };
    const both = await Promise.all([as(ccm).post(`/api/banks/${bank.id}/money-in`).send(again), as(ccm).post(`/api/banks/${bank.id}/money-in`).send(again)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await balanceOf(bank.id)).toBe(60_000.5);

    const { entries, more } = (await as(admin).get(`/api/banks/${bank.id}/entries`)).body;
    expect(entries.map((e: any) => [e.kind, e.amount, e.balance_after])).toEqual([["MONEY_IN", 10_000, 60_000.5], ["BALANCE", 50_000.5, 50_000.5]]);
    expect(more).toBe(false);
  });

  it("is refused for a bank not in use, a repeated bank and other roles, changing nothing", async () => {
    const [bank, old] = [await makeBank(), await makeBank()];
    await prisma.bankAccount.update({ where: { id: old.id }, data: { status: "ARCHIVED" } });
    const send = (balances: object[]) => as(ccm).put("/api/banks/balances").send({ balances });
    expect((await send([{ bank_id: bank.id, balance: 5 }, { bank_id: old.id, balance: 5 }])).status).toBe(409);
    expect((await send([{ bank_id: bank.id, balance: 5 }, { bank_id: bank.id, balance: 6 }])).status).toBe(400);
    expect((await prisma.bankAccount.findUniqueOrThrow({ where: { id: bank.id } })).balance).toBeNull();
    for (const u of [csm, accounts, head]) expect((await setTo(u, bank.id, 5)).status).toBe(403);
    expect((await as(head).get("/api/banks")).status).toBe(200);
  });
});

describe("paying from a bank", () => {
  it("takes the money off once, however many times it is clicked, and may go below zero", async () => {
    const bank = await makeBank();
    await setTo(ccm, bank.id, 1_000);
    const { id } = await approved(1_500, bank.id);
    expect(await balanceOf(bank.id)).toBe(1_000);
    const tries = await Promise.all([step(ccm, id, "mark-paid"), step(ccm, id, "mark-paid"), step(ccm, id, "mark-paid")]);
    expect(tries.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await balanceOf(bank.id)).toBe(-500);
    expect(await prisma.bankEntry.count({ where: { bank_id: bank.id, kind: "PAYMENT" } })).toBe(1);
  });

  it("keeps the balance right when several payments go out at once", async () => {
    const bank = await makeBank();
    await setTo(ccm, bank.id, 10_000);
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await approved(1_000, bank.id));
    const paid = await Promise.all(made.map((r) => step(ccm, r.id, "mark-paid")));
    expect(paid.every((r) => r.status === 200)).toBe(true);
    expect(await balanceOf(bank.id)).toBe(5_000);
  });

  it("can go from another bank than the one picked at approval", async () => {
    const [first, second] = [await makeBank(), await makeBank()];
    await prisma.bankAccount.updateMany({ where: { id: { in: [first.id, second.id] } }, data: { balance: 900 } });
    const { id } = await approved(400, first.id);
    expect((await step(ccm, id, "mark-paid", { bank_id: second.id })).body.request.bank.id).toBe(second.id);
    expect([await balanceOf(first.id), await balanceOf(second.id)]).toEqual([900, 500]);
  });
});

describe("money returned and more money sent", () => {
  it("2,000 paid, 1,500 spent and 500 returned costs the order 1,500 and closes with nothing left over", async () => {
    const bank = await makeBank();
    await setTo(ccm, bank.id, 10_000);
    const { id, orderId } = await approved(2_000, bank.id);
    const back = { amount: 500, bank_id: bank.id, idempotency_key: key() };
    expect((await step(ccm, id, "returned", back)).status).toBe(409);
    await step(ccm, id, "mark-paid");
    for (const u of [csm, admin]) expect((await step(u, id, "returned", back)).status).toBe(403);
    expect((await step(ccm, id, "returned", { ...back, amount: 2_001 })).status).toBe(409);

    const twice = await Promise.all([step(ccm, id, "returned", back), step(ccm, id, "returned", back)]);
    expect(twice.map((r) => r.status)).toEqual([200, 200]);
    expect(await balanceOf(bank.id)).toBe(8_500);
    const r = (await as(ccm).get(`/api/payment-requests/${id}`)).body;
    expect(r.request).toMatchObject({ paid_amount: 1_500, money: { first_paid: 2_000, returned: 500, extra: 0 }, order_money: { paid: 1_500, requested: 1_500 } });
    expect(r.events.filter((e: any) => e.action === "MONEY_RETURNED")).toHaveLength(1);
    // The requester sees the amounts, never which bank.
    const theirs = (await as(csm).get(`/api/payment-requests/${id}`)).body.request;
    expect(theirs.money.moves).toHaveLength(1);
    expect(theirs.money.moves[0]).not.toHaveProperty("bank");

    await step(csm, id, "expense", { amount: 1_500 });
    await step(ccm, id, "expense/accept");
    await prisma.paymentAttachment.create({ data: { request_id: id, order_id: orderId, kind: "BILL", original_name: "b.pdf", mime: "application/pdf", size_bytes: 1, sha256: uniq("s"), uploaded_by: csm.id } });
    expect((await step(ccm, id, "close")).body.request).toMatchObject({ status: "CLOSED", expense: { balance: 0 } });
  });

  it("never lets more come back than was paid, even at once", async () => {
    const bank = await makeBank();
    await setTo(ccm, bank.id, 5_000);
    const { id } = await approved(1_000, bank.id);
    await step(ccm, id, "mark-paid");
    const tries = await Promise.all([1, 2, 3].map(() => step(ccm, id, "returned", { amount: 600, bank_id: bank.id, idempotency_key: key() })));
    expect(tries.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await balanceOf(bank.id)).toBe(4_600);
  });

  it("adds more on the same request, and opens a closed one again so it is accounted for", async () => {
    const bank = await makeBank();
    await setTo(ccm, bank.id, 10_000);
    const { id, orderId } = await approved(4_000, bank.id);
    await step(ccm, id, "mark-paid");
    await prisma.paymentAttachment.create({ data: { request_id: id, order_id: orderId, kind: "BILL", original_name: "b.pdf", mime: "application/pdf", size_bytes: 1, sha256: uniq("s"), uploaded_by: csm.id } });
    await step(csm, id, "expense", { amount: 4_000 });
    await step(ccm, id, "expense/accept");
    expect((await step(ccm, id, "close")).body.request.status).toBe("CLOSED");

    const more = { amount: 1_500, bank_id: bank.id, idempotency_key: key() };
    expect((await step(ccm, id, "extra", more)).status).toBe(400);
    const res = await step(ccm, id, "extra", { ...more, note: "Second trip" });
    expect(res.body.request).toMatchObject({ status: "PAID", paid_amount: 5_500, money: { first_paid: 4_000, extra: 1_500 }, expense: { accepted_at: null } });
    expect(await balanceOf(bank.id)).toBe(4_500);
    // Over the Admin's limit in all, so the Admin hears about it.
    expect(await prisma.notification.count({ where: { user_id: admin.id, title: "More paid on a request", link: `pr/${id}` } })).toBe(1);
    expect((await as(csm).get(`/api/payment-requests/${id}`)).body.request.expense.can_send).toBe(true);
  });
});

describe("the morning reminder", () => {
  beforeEach(async () => {
    await prisma.bankAccount.updateMany({ where: { status: "ACTIVE" }, data: { status: "ARCHIVED" } });
    await prisma.notification.deleteMany({ where: { title: { in: [REMIND_TITLE, READY_TITLE] } } });
  });

  it("asks Cost Control once a day, and tells the Admin once when every bank is in", async () => {
    const [a, b] = [await makeBank(), await makeBank()];
    expect(await sendBankReminders()).toBe(1);
    expect(await sendBankReminders()).toBe(0);
    const told = () => prisma.notification.findMany({ where: { user_id: admin.id, title: READY_TITLE } });
    await setTo(ccm, a.id, 100);
    expect(await told()).toHaveLength(0);
    await setTo(ccm, b.id, 250);
    expect((await told())[0].body).toMatch(/₹350 in all/);
    await setTo(ccm, b.id, 300);
    expect(await told()).toHaveLength(1);
    await prisma.notification.deleteMany({ where: { title: REMIND_TITLE } });
    expect(await sendBankReminders()).toBe(0);
  });
});
