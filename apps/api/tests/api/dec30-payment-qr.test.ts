import { beforeAll, describe, expect, it } from "vitest";
import { as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, uniq } from "./helpers";

/** Paid on a saved QR in place of a typed UPI ID (owner, 2026-12-30). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, ccm: User, csm: User, otherCsm: User, paster: User, stranger: User, manager: User;
let bank_id: number;
/** Enough of a PNG for the type check; `mark` tells two apart. */
const png = (mark: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(mark.padEnd(16))]);

beforeAll(async () => {
  [admin, ccm, csm, otherCsm, paster, stranger, manager] = await Promise.all([
    makeUser("ADMIN"), makeUser("COST_CONTROL_MANAGER"), makeUser("CSM"), makeUser("CSM"), makeUser("PASTER"), makeUser("PASTER"), makeUser("OPERATION_MANAGER"),
  ]);
  bank_id = (await makeBank()).id;
  await onlyActiveCcm(ccm);
});

const upload = (u: User, path: string, data: Buffer) => as(u).post(`/api/pay-qr/${path}`).set("Content-Type", "image/png").send(data);
const ask = async (over: Record<string, unknown> = {}) => {
  const { order } = await makeOrder(csm);
  return as(csm).post("/api/payment-requests").send({ order_id: order.id, amount: 500, purpose: "Scaffolding", bill_details_required: true, upi_method: "QR", idempotency_key: uniq("idem-key-"), ...over });
};
const act = (u: User, id: number, action: string, body = {}) => as(u).post(`/api/payment-requests/${id}/${action}`).send(body);
const row = (id: number) => prisma.paymentRequest.findUniqueOrThrow({ where: { id } });
const seen = async (u: User, id: number) => (await as(u).get(`/api/payment-requests/${id}`)).body.request;

describe("the saved QR", () => {
  it("is asked for before it is saved, and refused", async () => {
    const res = await ask({ payee_id: paster.id });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("no QR saved yet");
  });

  it("is saved by the person, an Admin, Cost Control or a CSM, and by nobody else", async () => {
    expect((await upload(paster, "me", png("first"))).status).toBe(201);
    expect((await upload(admin, `user/${paster.id}`, png("second"))).status).toBe(201);
    expect(await prisma.notification.count({ where: { user_id: paster.id, title: "Your payment QR was updated" } })).toBe(1);
    expect((await as(paster).get("/api/pay-qr/me")).body.qr.updated_by.id).toBe(admin.id);

    // Any employee has one, and a CSM adds those of field staff only (owner, 2026-12-31).
    for (const u of [csm, ccm]) expect((await upload(u, `user/${paster.id}`, png("second"))).status).toBe(201);
    expect((await upload(admin, `user/${csm.id}`, png("csm"))).status).toBe(201);
    expect((await upload(csm, `user/${otherCsm.id}`, png("bad"))).status).toBeGreaterThanOrEqual(403);
    for (const u of [manager, stranger]) expect((await upload(u, `user/${paster.id}`, png("bad"))).status).toBe(403);
    expect((await upload(csm, "me", png("bad"))).status).toBe(403);
    expect((await upload(paster, "me", Buffer.from("%PDF-1.4 not a picture"))).status).toBe(415);
    expect(await prisma.payQr.count({ where: { user_id: paster.id } })).toBe(4);
  });

  it("is seen by those who pay or ask, not by other field staff", async () => {
    const { url } = (await as(paster).get("/api/pay-qr/me")).body.qr;
    for (const u of [paster, admin, ccm, csm]) {
      const res = await as(u).get(`/api${url}`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("image/png");
      expect(res.body.equals(png("second"))).toBe(true);
    }
    for (const u of [stranger, manager]) expect((await as(u).get(`/api${url}`)).status).toBe(404);
  });
});

describe("a request paid on a QR", () => {
  it("shows the newest QR with a warning, and is paid only on the one the payer saw", async () => {
    const res = await ask({ payee_id: paster.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.request.id;
    const first = res.body.request.qr;
    expect(res.body.request).toMatchObject({ upi_method: "QR", upi_id: null, qr: { changed: false } });
    expect(res.body.request.requester.pay_qrs).toBeUndefined();

    await act(ccm, id, "approve", { bank_id });
    await upload(paster, "me", png("third"));
    const now = (await seen(ccm, id)).qr;
    expect(now).toMatchObject({ changed: true, updated_by: { id: paster.id } });
    expect(now.id).not.toBe(first.id);

    expect((await act(ccm, id, "mark-paid")).status).toBe(409);
    expect((await act(ccm, id, "mark-paid", { qr_id: first.id })).status).toBe(409);
    const paid = await act(ccm, id, "mark-paid", { qr_id: now.id });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(await row(id)).toMatchObject({ status: "PAID", qr_id: now.id });

    // Replaced again: the paid request keeps the QR it was paid on.
    await upload(paster, "me", png("fourth"));
    expect((await seen(ccm, id)).qr).toMatchObject({ id: now.id, changed: false });
  });

  it("is for field staff: a CSM is paid on a number", async () => {
    const res = await ask();
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("mobile number");
  });

  it("takes a QR photo for someone given by name, kept to that request", async () => {
    const data = (mark: string) => ({ data: png(mark).toString("base64") });
    expect((await ask({ payee_name: "Raju scaffolding" })).status).toBe(400);
    expect((await ask({ payee_name: "Raju scaffolding", qr: { data: Buffer.from("not a picture at all").toString("base64") } })).status).toBe(415);
    const res = await ask({ payee_name: "Raju scaffolding", qr: data("raju") });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { id, qr } = res.body.request;
    expect((await as(csm).get(`/api${qr.url}`)).body.equals(png("raju"))).toBe(true);
    expect((await as(otherCsm).get(`/api${qr.url}`)).status).toBe(404);

    // Rejected, then sent again: the QR stays unless a new one is given.
    const again = { amount: 500, purpose: "Scaffolding", upi_method: "QR" };
    await act(ccm, id, "reject", { note: "Too much" });
    expect((await act(csm, id, "resubmit", again)).status).toBe(200);
    expect((await row(id)).qr_id).toBe(qr.id);
    await act(ccm, id, "reject", { note: "Wrong QR" });
    expect((await act(csm, id, "resubmit", { ...again, qr: data("raju two") })).status).toBe(200);
    const next = (await row(id)).qr_id!;
    expect(next).not.toBe(qr.id);

    await act(ccm, id, "approve", { bank_id });
    expect((await act(ccm, id, "mark-paid", { qr_id: next })).status).toBe(200);
  });

  it("can move from a QR to a mobile number", async () => {
    const id = (await ask({ payee_id: paster.id })).body.request.id;
    await act(ccm, id, "reject", { note: "QR does not scan" });
    expect((await act(csm, id, "resubmit", { amount: 500, purpose: "Scaffolding", upi_method: "MOBILE", upi_id: "9876543210" })).status).toBe(200);
    expect(await row(id)).toMatchObject({ upi_method: "MOBILE", upi_id: "9876543210", qr_id: null });
  });
});
