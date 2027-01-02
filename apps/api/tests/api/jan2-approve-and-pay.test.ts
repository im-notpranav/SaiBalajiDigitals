import { beforeAll, describe, expect, it } from "vitest";
import { as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, testBill, uniq } from "./helpers";

/** Cost Control approves and pays in one step, and the saved QR is the chosen way to pay (owner, 2027-01-02). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, ccm: User, csm: User, paster: User, accounts: User, opsHead: User;
let bank_id: number;
const png = (mark: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(mark.padEnd(16))]);

beforeAll(async () => {
  [admin, ccm, csm, accounts, opsHead] = await Promise.all([makeUser("ADMIN"), makeUser("COST_CONTROL_MANAGER"), makeUser("CSM"), makeUser("ACCOUNTS"), makeUser("OPERATIONS_HEAD")]);
  await onlyActiveCcm(ccm);
  bank_id = (await makeBank()).id;
});

/** Each for a new paster, as two bills still missing hold up the next payment. */
const ask = async (over: Record<string, unknown> = {}) => {
  paster = await makeUser("PASTER");
  const { order } = await makeOrder(csm);
  const res = await as(csm).post("/api/payment-requests").send({
    order_id: order.id, amount: 500, purpose: "Scaffolding", bill_details_required: true, upi_method: "MOBILE", upi_id: "9876543210", payee_id: paster.id, idempotency_key: uniq("idem-key-"), ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.request.id as number;
};
const act = (u: User, id: number, action: string, body = {}) => as(u).post(`/api/payment-requests/${id}/${action}`).send(body);
const both = (u: User, id: number, body: object = {}) => act(u, id, "approve-and-pay", { bank_id, ...body });
const row = (id: number) => prisma.paymentRequest.findUniqueOrThrow({ where: { id } });
const entries = (id: number) => prisma.bankEntry.findMany({ where: { request_id: id } });
const untouched = async (id: number, status: string) => {
  expect(await row(id)).toMatchObject({ status, paid_at: null, bank_id: null });
  expect(await entries(id)).toEqual([]);
  expect(await prisma.paymentRequestEvent.count({ where: { request_id: id, action: { in: ["APPROVE", "MARK_PAID"] }, actor_id: ccm.id } })).toBe(0);
};

describe("approve and pay", () => {
  it("does both steps with one bank entry, both history lines and both messages", async () => {
    const id = await ask();
    const res = await both(ccm, id, { payment_reference: "UTR12345" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.request).toMatchObject({ status: "PAID", paid_amount: 500, approved_by: { id: ccm.id } });
    expect(await row(id)).toMatchObject({ bank_id, paid_by: ccm.id, payment_reference: "UTR12345" });
    const moved = await entries(id);
    expect(moved.map((e) => [e.kind, Number(e.amount), e.bank_id])).toEqual([["PAYMENT", -500, bank_id]]);
    const events = await prisma.paymentRequestEvent.findMany({ where: { request_id: id }, orderBy: { id: "asc" } });
    expect(events.map((e) => [e.action, e.from_status, e.to_status])).toEqual([["SUBMIT", null, "CCM_REVIEW"], ["APPROVE", "CCM_REVIEW", "PAYMENT_PENDING"], ["MARK_PAID", "PAYMENT_PENDING", "PAID"]]);
    for (const u of [csm, paster]) expect((await prisma.notification.findMany({ where: { user_id: u.id, link: `pr/${id}` }, orderBy: { id: "asc" } })).map((n) => n.title)).toEqual(expect.arrayContaining(["Payment request approved", "Payment sent"]));
  });

  it("closes one that has its bill, after the Admin's own check", async () => {
    const id = await ask({ bill_details_required: false, bill: testBill() });
    const early = await both(ccm, id);
    expect(early.status).toBe(409);
    expect(early.body.message).toContain("waits for the Admin");
    expect((await both(admin, id)).status).toBe(409);
    await untouched(id, "ADMIN_REVIEW");
    await act(admin, id, "approve");
    expect((await both(ccm, id)).body.request.status).toBe("CLOSED");
    expect((await entries(id)).length).toBe(1);
  });

  it("is refused from anyone else, and when something is missing nothing at all is saved", async () => {
    const id = await ask();
    for (const u of [admin, opsHead, csm, paster, accounts]) expect((await both(u, id)).status, u.role).toBe(403);
    expect((await both(ccm, id, { bank_id: null })).status).toBe(400);
    // The approval itself would pass here; the payment does not, so neither is kept.
    expect((await both(ccm, id, { paid_amount: 900 })).status).toBe(409);
    expect((await both(ccm, id, { paid_amount: 400 })).status).toBe(400);
    expect((await both(ccm, id, { payment_reference: "12" })).status).toBe(400);
    await untouched(id, "CCM_REVIEW");
    expect((await both(ccm, 99_999_999)).status).toBe(404);
  });

  it("is refused once approved, paid or rejected", async () => {
    const approved = await ask(), refused = await ask();
    await act(ccm, approved, "approve", { bank_id });
    expect((await both(ccm, approved)).status).toBe(409);
    await act(ccm, approved, "mark-paid");
    expect((await both(ccm, approved)).status).toBe(409);
    expect((await entries(approved)).length).toBe(1);
    await act(ccm, refused, "reject", { note: "Not needed" });
    expect((await both(ccm, refused)).status).toBe(409);
  });

  it("pays once when pressed twice at the same moment", async () => {
    const before = Number((await prisma.bankEntry.aggregate({ where: { bank_id }, _sum: { amount: true } }))._sum.amount ?? 0);
    const id = await ask();
    const got = await Promise.all([both(ccm, id), both(ccm, id), both(ccm, id)]);
    expect(got.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await entries(id)).length).toBe(1);
    expect(await prisma.paymentRequestEvent.count({ where: { request_id: id, action: { in: ["APPROVE", "MARK_PAID"] } } })).toBe(2);
    expect(Number((await prisma.bankEntry.aggregate({ where: { bank_id }, _sum: { amount: true } }))._sum.amount ?? 0)).toBe(before - 500);
  });

  it("is the Admin's only while there is no Cost Control Manager, with the reason", async () => {
    const id = await ask();
    await prisma.user.update({ where: { id: ccm.id }, data: { is_active: false } });
    try {
      expect((await both(admin, id)).status).toBe(400);
      expect((await entries(id)).length).toBe(0);
      expect((await both(opsHead, id, { note: "Nobody is there" })).status).toBe(403);
      expect((await both(admin, id, { note: "Cost Control is on leave" })).status).toBe(200);
      const events = await prisma.paymentRequestEvent.findMany({ where: { request_id: id, actor_id: admin.id } });
      expect(events.every((e) => e.note?.includes("Cost Control is on leave"))).toBe(true);
      expect(events.length).toBe(2);
    } finally {
      await prisma.user.update({ where: { id: ccm.id }, data: { is_active: true } });
    }
  });
});

describe("the saved QR of someone asked for on a number", () => {
  const save = (mark: string) => as(admin).post(`/api/pay-qr/user/${paster.id}`).set("Content-Type", "image/png").send(png(mark));
  it("can be paid on, and only the one the payer saw", async () => {
    const id = await ask();
    expect((await both(ccm, id, { qr_id: 1 })).status).toBe(409);
    await save("one");
    const seen = (await as(ccm).get(`/api/payment-requests/${id}`)).body.request;
    expect(seen).toMatchObject({ upi_method: "MOBILE", qr: null });
    await save("two");
    expect((await both(ccm, id, { qr_id: seen.saved_qr.id })).status).toBe(409);
    await untouched(id, "CCM_REVIEW");
    const now = (await as(ccm).get(`/api/payment-requests/${id}`)).body.request.saved_qr.id;
    expect((await both(ccm, id, { qr_id: now })).status).toBe(200);
    expect(await row(id)).toMatchObject({ upi_method: "QR", upi_id: null, qr_id: now });
    expect((await prisma.paymentRequestEvent.findFirstOrThrow({ where: { request_id: id, action: "MARK_PAID" } })).note).toContain("their UPI QR");
  });

  it("leaves paying on the number as it was", async () => {
    const id = await ask();
    expect((await both(ccm, id)).status).toBe(200);
    expect(await row(id)).toMatchObject({ upi_method: "MOBILE", upi_id: "9876543210", qr_id: null });
  });
});
