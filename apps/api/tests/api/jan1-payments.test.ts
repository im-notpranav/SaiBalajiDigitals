import { beforeAll, describe, expect, it } from "vitest";
import { as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, testBill, uniq } from "./helpers";

/** Payment requests sent back to be corrected, and the UPI number in bank details (owner, 2027-01-01). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, ccm: User, csm: User, paster: User, other: User, opsHead: User, manager: User, accounts: User;
let bank_id: number;

beforeAll(async () => {
  [admin, ccm, csm, paster, other, opsHead, manager, accounts] = await Promise.all([
    makeUser("ADMIN"), makeUser("COST_CONTROL_MANAGER"), makeUser("CSM"), makeUser("PASTER"), makeUser("PASTER"), makeUser("OPERATIONS_HEAD"), makeUser("OPERATION_MANAGER"), makeUser("ACCOUNTS"),
  ]);
  await onlyActiveCcm(ccm);
  bank_id = (await makeBank()).id;
});

const TYPED = "9876543210";
const SAVED = "9123456780";
const ask = async (over: Record<string, unknown> = {}) => {
  const { order } = await makeOrder(csm);
  const res = await as(csm).post("/api/payment-requests").send({
    order_id: order.id, amount: 500, purpose: "Scaffolding", bill_details_required: true, upi_method: "MOBILE", upi_id: TYPED, idempotency_key: uniq("idem-key-"), ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.request.id as number;
};
const act = (u: User, id: number, action: string, body = {}) => as(u).post(`/api/payment-requests/${id}/${action}`).send(body);
const seen = async (u: User, id: number) => (await as(u).get(`/api/payment-requests/${id}`)).body;
const row = (id: number) => prisma.paymentRequest.findUniqueOrThrow({ where: { id } });
const again = { amount: 500, purpose: "Scaffolding", upi_method: "MOBILE", upi_id: TYPED };
const saveUpi = (u: User, of: User, upi_number: string) => as(u).put(`/api/employee-bank/${of.id}`).send({ bank: { upi_number } });

describe("sending a request back", () => {
  it("needs what to correct, and tells only the requester", async () => {
    const id = await ask({ payee_id: paster.id });
    expect((await act(ccm, id, "return")).status).toBe(400);
    for (const u of [admin, csm, opsHead]) expect((await act(u, id, "return", { note: "Wrong amount" })).status).toBe(403);
    expect((await act(manager, id, "return", { note: "Wrong amount" })).status).toBe(404);
    const res = await act(ccm, id, "return", { note: "Write the store name" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await row(id)).toMatchObject({ status: "INFO_REQUESTED", returned_from: "CCM_REVIEW" });
    const told = await prisma.notification.findMany({ where: { link: `pr/${id}`, title: "Payment request sent back" } });
    expect(told.map((n) => n.user_id)).toEqual([csm.id]);
    expect(told[0]!.body).toContain("Write the store name");
    expect((await act(ccm, id, "approve", { bank_id })).status).toBe(409);
  });

  it("waits in the requester's pending tasks, and goes back to the step it came from", async () => {
    const id = await ask({ bill_details_required: false, bill: testBill() });
    await act(admin, id, "approve");
    await act(ccm, id, "return", { note: "The bill is not clear" });
    expect(JSON.stringify((await as(csm).get("/api/pending-tasks")).body)).toContain(`pr/${id}`);

    const { request, attachments, events } = await seen(csm, id);
    expect(request.actions).toEqual(["RESUBMIT", "CANCEL"]);
    expect(events.at(-1)).toMatchObject({ action: "RETURN", note: "The bill is not clear", actor: { id: ccm.id } });
    // The files are the requester's to change, though the Admin had approved it, but a bill must be there in the end.
    expect(attachments[0].can_remove).toBe(true);
    expect((await as(csm).delete(`/api/payment-requests/${id}/attachments/${attachments[0].id}`)).status).toBe(200);
    expect((await act(csm, id, "resubmit", again)).status).toBe(409);
    const bill = Buffer.from(testBill().data, "base64");
    expect((await as(csm).post(`/api/payment-requests/${id}/attachments?kind=BILL&name=bill.jpg`).set("Content-Type", "image/jpeg").send(bill)).status).toBe(201);

    expect((await act(other, id, "resubmit", again)).status).toBe(404);
    const sent = await act(csm, id, "resubmit", { ...again, amount: 450, purpose: "Scaffolding for store 2", remarks: "New bill added" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(await row(id)).toMatchObject({ status: "CCM_REVIEW", returned_from: null, purpose: "Scaffolding for store 2", remarks: "New bill added" });
    expect(await prisma.notification.count({ where: { user_id: ccm.id, link: `pr/${id}`, title: "Payment request corrected and sent again" } })).toBe(1);
  });

  it("works while it waits to be paid: a small correction returns there, a new number is approved again", async () => {
    const id = await ask();
    await act(ccm, id, "approve", { bank_id });
    expect((await act(admin, id, "return", { note: "Check the number" })).status).toBe(403);
    const back = await act(ccm, id, "return", { note: "Say what it was for" });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    await act(csm, id, "resubmit", { ...again, remarks: "Two days of scaffolding" });
    expect(await row(id)).toMatchObject({ status: "PAYMENT_PENDING", bank_id });

    await act(ccm, id, "return", { note: "The number does not work" });
    await act(csm, id, "resubmit", { ...again, upi_id: "9000000001" });
    expect(await row(id)).toMatchObject({ status: "CCM_REVIEW", bank_id: null });
    // The earlier approval was for the old number, so it no longer shows as approved.
    expect((await seen(ccm, id)).request.approved_by).toBeNull();
  });

  it("does not trap an approved request: Cost Control may reject it and the requester may withdraw it", async () => {
    const approvedAndBack = async () => {
      const id = await ask();
      await act(ccm, id, "approve", { bank_id });
      expect((await act(ccm, id, "return", { note: "Check the number" })).status).toBe(200);
      return id;
    };
    const refused = await approvedAndBack();
    expect((await seen(ccm, refused)).request.actions).toEqual(["REJECT"]);
    expect((await seen(admin, refused)).request.actions).toEqual([]);
    expect((await act(admin, refused, "reject", { note: "Not needed" })).status).toBe(403);
    expect((await act(ccm, refused, "reject")).status).toBe(400);
    expect((await act(ccm, refused, "reject", { note: "Not needed" })).status).toBe(200);
    expect((await row(refused)).status).toBe("REJECTED");

    const dropped = await approvedAndBack();
    expect((await act(other, dropped, "cancel")).status).toBe(404);
    expect((await act(csm, dropped, "cancel")).status).toBe(200);
    expect((await row(dropped)).status).toBe("CANCELLED");
    // It was with Cost Control to pay, so they hear of it.
    expect(await prisma.notification.count({ where: { user_id: ccm.id, link: `pr/${dropped}`, title: "Payment request withdrawn" } })).toBe(1);
  });

  it("a rejected request is not sent again once its order is cancelled; one sent back is", async () => {
    const [rejected, back] = [await ask(), await ask()];
    await act(ccm, rejected, "reject", { note: "Wrong amount" });
    await act(ccm, back, "return", { note: "Wrong purpose" });
    for (const id of [rejected, back]) await prisma.order.update({ where: { id: (await row(id)).order_id }, data: { status: "Completed", cancelled_at: new Date() } });
    const res = await act(csm, rejected, "resubmit", again);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("This order is cancelled, so it takes no new payment requests.");
    expect((await row(rejected)).status).toBe("REJECTED");
    expect((await act(csm, back, "resubmit", again)).status).toBe(200);
  });

  it("the Admin's queue has the longest waiting first", async () => {
    const first = await ask({ amount: 20_000 });
    const second = await ask({ amount: 20_000 });
    await prisma.paymentRequest.update({ where: { id: second }, data: { status_changed_at: new Date(Date.now() - 3 * 86_400_000) } });
    const ids = (await as(admin).get("/api/payment-requests?scope=queue")).body.requests.map((r: { id: number }) => r.id);
    expect(ids.indexOf(second)).toBeLessThan(ids.indexOf(first));
  });
});

describe("the UPI number in bank details", () => {
  it("is saved alone, as ten digits, by the Admin and Cost Control", async () => {
    const u = await makeUser("PASTER");
    for (const [by, typed] of [[admin, "+91 91234 56780"], [ccm, "91234 56781"]] as const) {
      const res = await saveUpi(by, u, typed);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.bank).toMatchObject({ account_number: "", upi_number: typed.replace("+91", "").replace(/ /g, "") });
    }
    for (const bad of ["12345", "5123456780", "91234567801"]) expect((await saveUpi(admin, u, bad)).status).toBe(400);
    const logs = JSON.stringify(
      [
        await prisma.auditLog.findMany({ where: { table_name: "EmployeeBank", record_id: u.id } }),
        await prisma.notification.findMany({ where: { user_id: u.id } }),
      ],
      (_, v) => (typeof v === "bigint" ? String(v) : v),
    );
    expect(logs).toContain("UPI number ending 6781");
    expect(logs).not.toContain("9123456781");

    // A page opened before this does not send the number, and does not wipe it.
    const old = await as(admin).put(`/api/employee-bank/${u.id}`).send({ bank: { account_number: "000000001234" } });
    expect(old.body.bank).toMatchObject({ account_number: "000000001234", upi_number: "9123456781" });
    await as(admin).put(`/api/employee-bank/${u.id}`).send({ bank: { upi_number: "" } });
    expect(await prisma.employeeBank.count({ where: { user_id: u.id } })).toBe(0);
  });

  it("is hidden from those who do not see bank details", async () => {
    await saveUpi(admin, paster, SAVED);
    for (const u of [csm, accounts, manager, opsHead, paster]) {
      expect([403, 404]).toContain((await as(u).get(`/api/employee-bank/${paster.id}`)).status);
      expect((await saveUpi(u, paster, TYPED)).status).toBe(403);
      expect(JSON.stringify((await as(u).get("/api/employee-bank")).body)).not.toContain(SAVED);
    }
  });

  it("fills itself in on a request: one's own, and a CSM's for the person they pay", async () => {
    await prisma.user.update({ where: { id: paster.id }, data: { phone: "9888877777" } });
    const q = (u: User) => as(u).get("/api/payment-requests/order-options").then((r) => r.body);
    expect((await q(paster)).my_pay_to).toEqual({ upi_method: "MOBILE", upi_id: SAVED });
    expect((await q(csm)).field_people.find((p: { id: number }) => p.id === paster.id).pay_to.upi_id).toBe(SAVED);
    expect(JSON.stringify(await q(other))).not.toContain(SAVED);
    for (const u of [admin, accounts]) expect((await as(u).get("/api/payment-requests/order-options")).status).toBe(403);
  });

  it("marks a request paid on another number, for Cost Control and the Admin only", async () => {
    const id = await ask({ payee_id: paster.id });
    for (const u of [ccm, admin]) expect((await seen(u, id)).request.saved_upi_number).toBe(SAVED);
    for (const u of [csm, paster, opsHead]) expect(JSON.stringify(await seen(u, id))).not.toContain(SAVED);
    const list = async (u: User) => JSON.stringify((await as(u).get("/api/payment-requests")).body);
    expect(await list(ccm)).toContain(SAVED);
    for (const u of [csm, paster, opsHead]) expect(await list(u)).not.toContain(SAVED);

    // Read afresh each time: once the saved number is the same, the mark is gone.
    await saveUpi(admin, paster, TYPED);
    expect((await seen(ccm, id)).request.saved_upi_number).toBeNull();
    await saveUpi(admin, paster, SAVED);
    expect((await seen(ccm, await ask({ payee_id: paster.id, upi_id: SAVED }))).request.saved_upi_number).toBeNull();
    expect((await seen(ccm, await ask({ payee_name: "Raju scaffolding" }))).request.saved_upi_number).toBeNull();
    expect((await seen(ccm, await ask({ payee_id: other.id }))).request.saved_upi_number).toBeNull();
  });

  it("and the account are shown with the request to those who keep bank details", async () => {
    await as(admin).put(`/api/employee-bank/${paster.id}`).send({ bank: { account_number: "000000007777", bank_name: "Test Bank", upi_number: SAVED } });
    const id = await ask({ payee_id: paster.id });
    for (const u of [ccm, admin]) expect((await seen(u, id)).payee_bank).toMatchObject({ account_number: "000000007777" });
    for (const u of [csm, paster, opsHead]) expect((await seen(u, id)).payee_bank).toBeNull();
    expect((await seen(ccm, await ask({ payee_name: "Raju scaffolding" }))).payee_bank).toBeNull();
  });
});
