import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, testBill, uniq } from "./helpers";

/** Asking for someone else, the bill with the request, accept or reject, and paying at once (owner, 2026-12-23). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, ccm: User, csm: User, paster: User, stranger: User;
let bank_id: number;

beforeAll(async () => {
  [admin, ccm, csm, paster, stranger] = await Promise.all([makeUser("ADMIN"), makeUser("COST_CONTROL_MANAGER"), makeUser("CSM"), makeUser("PASTER"), makeUser("PASTER")]);
  await prisma.user.update({ where: { id: paster.id }, data: { phone: "+91 98765 43210" } });
  bank_id = (await makeBank()).id;
});
beforeEach(async () => {
  await prisma.user.update({ where: { id: ccm.id }, data: { is_active: true } });
  await onlyActiveCcm(ccm);
});

async function orderWithTeam() {
  const { order } = await makeOrder(csm);
  const day = new Date("2026-12-24");
  const job = await prisma.workJob.create({
    data: {
      order_id: order.id, csm_user_id: csm.id, start_date: day, end_date: day, locality: "LOCAL",
      members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: day, end_date: day, blocks_calendar: false } },
    } as any,
  });
  return { order, job };
}
const post = (u: User, orderId: number, over: Record<string, unknown> = {}) =>
  as(u).post("/api/payment-requests").send({
    order_id: orderId, amount: 500, purpose: "Scaffolding", bill_details_required: true, upi_method: "MOBILE", upi_id: "9876543210", idempotency_key: uniq("idem-key-"), ...over,
  });
const act = (u: User, id: number, action: string, body = {}) => as(u).post(`/api/payment-requests/${id}/${action}`).send(body);
const row = (id: number) => prisma.paymentRequest.findUniqueOrThrow({ where: { id } });

describe("a CSM asks for the paster on the order", () => {
  it("offers the team with their numbers, and the paster can follow it and bring the bill", async () => {
    const { order, job } = await orderWithTeam();
    const opts = await as(csm).get(`/api/payment-requests/order-options?q=${order.order_no}`);
    expect(opts.body.orders[0].people).toEqual([
      { id: paster.id, name: paster.name, slot_role: "PASTER", work_job_id: job.id, pay_to: { upi_method: "MOBILE", upi_id: "9876543210" }, qr: null, held: null },
    ]);

    const res = await post(csm, order.id, { payee_id: paster.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.request.id;
    expect(res.body.request).toMatchObject({ payee: { id: paster.id }, requester: { id: csm.id }, status: "CCM_REVIEW" });
    expect((await row(id)).work_job_id).toBe(job.id);
    expect(await prisma.notification.count({ where: { user_id: paster.id, link: `pr/${id}` } })).toBe(1);

    expect((await as(paster).get("/api/payment-requests")).body.requests.some((r: any) => r.id === id)).toBe(true);
    expect((await as(paster).get(`/api/payment-requests/${id}`)).body.request.attach_kinds).toEqual(["BILL", "PHOTO"]);
    expect((await as(stranger).get(`/api/payment-requests/${id}`)).status).toBe(404);

    // Paid, then the paster enters what was spent; it stays the CSM's to answer for.
    await act(ccm, id, "approve", { bank_id });
    expect((await act(ccm, id, "mark-paid")).status).toBe(200);
    expect((await row(id)).status).toBe("PAID");
    expect((await act(paster, id, "expense", { amount: 450 })).status).toBe(200);
  });

  it("or for any other field staff (2026-12-24), never office staff, and only a CSM asks", async () => {
    const { order } = await orderWithTeam();
    expect((await post(csm, order.id, { payee_id: stranger.id })).status).toBe(201);
    expect((await post(csm, order.id, { payee_id: ccm.id })).status).toBe(400);
    expect((await post(paster, order.id, { payee_name: "Someone" })).status).toBe(403);
    expect((await post(csm, order.id, { upi_id: null })).status).toBe(400);
  });

  it("or for someone else by name, whose number Cost Control enters when paying", async () => {
    const { order } = await orderWithTeam();
    const res = await post(csm, order.id, { payee_name: "Raju scaffolding", upi_id: null });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.request.id;
    await act(ccm, id, "approve", { bank_id });
    const blank = await act(ccm, id, "mark-paid");
    expect(blank.status).toBe(400);
    expect(blank.body.message).toContain("Raju scaffolding");
    expect((await act(ccm, id, "mark-paid", { upi_method: "MOBILE", upi_id: "91234 56789", payment_reference: "UTR12345" })).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: "PAID", upi_method: "MOBILE", upi_id: "9123456789" });
  });
});

describe("no need to submit details", () => {
  it("is refused without a bill, and closes as soon as it is paid", async () => {
    const { order } = await orderWithTeam();
    const none = await post(csm, order.id, { bill_details_required: false });
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/bill photo/);
    const text = { name: "bill.jpg", data: Buffer.from("not a photo at all").toString("base64") };
    expect((await post(csm, order.id, { bill_details_required: false, bill: text })).status).toBe(415);
    expect(await prisma.paymentRequest.count({ where: { order_id: order.id } })).toBe(0);

    // A real phone photo is far past the app's usual 1 MB body.
    const big = { name: "bill.jpg", data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3 * 1024 * 1024, 7)]).toString("base64") };
    const res = await post(csm, order.id, { bill_details_required: false, bill: big });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.request.id;
    expect(res.body.request).toMatchObject({ status: "ADMIN_REVIEW", attachment_counts: { BILL: 1 } });

    const file = await prisma.paymentAttachment.findFirstOrThrow({ where: { request_id: id } });
    expect((await as(csm).delete(`/api/payment-requests/${id}/attachments/${file.id}`)).status).toBe(409);

    await act(admin, id, "approve");
    await act(ccm, id, "approve", { bank_id });
    expect((await act(ccm, id, "mark-paid", {})).body.request.status).toBe("CLOSED");
    const events = await prisma.paymentRequestEvent.findMany({ where: { request_id: id }, orderBy: { id: "asc" } });
    expect(events.map((e) => e.action)).toEqual(["SUBMIT", "ATTACH", "APPROVE", "APPROVE", "MARK_PAID", "CLOSE"]);
  });
});

describe("after a rejection", () => {
  it("the same request is corrected and reviewed from the start, history kept", async () => {
    const { order } = await orderWithTeam();
    const id = (await post(csm, order.id, { bill_details_required: false, bill: testBill() })).body.request.id;
    await act(admin, id, "approve");
    expect((await act(ccm, id, "reject", { note: "The bill cannot be read" })).status).toBe(200);
    const seen = (await as(csm).get(`/api/payment-requests/${id}`)).body.request;
    expect(seen.actions).toEqual(["RESUBMIT"]);
    expect(seen.attach_kinds).toEqual(["BILL", "PHOTO"]);

    const again = await act(csm, id, "resubmit", { amount: 450, purpose: "Scaffolding", upi_method: "MOBILE", upi_id: "9876543210" });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.request.status).toBe("ADMIN_REVIEW");
    // The first approval no longer stands, so the CSM may withdraw it again.
    expect(again.body.request.actions).toContain("CANCEL");
    expect(await prisma.paymentRequestEvent.count({ where: { request_id: id, action: "REJECT" } })).toBe(1);
  });
});
