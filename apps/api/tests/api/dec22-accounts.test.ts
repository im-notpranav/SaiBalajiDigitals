import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-22, Accounts: payments sit on the order apart from its bills, an advance
 * goes to the oldest bill by itself, and a bill is asked of the CSM, sent, then confirmed.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, other: U, accounts: U, admin: U, pm: U;

beforeAll(async () => {
  [csm, other, accounts, admin, pm] = [await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("ADMIN"), await makeUser("OPERATION_MANAGER")];
});

const today = () => new Date().toISOString().slice(0, 10);
const pay = (id: number, amount: number, over: object = {}) => as(accounts).post(`/api/orders/${id}/payments`).send({ amount, paid_on: today(), ...over });
const bill = (id: number, bill_amount: number) => as(accounts).post(`/api/orders/${id}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount, billing_date: today(), store_ids: [] });
const status = async (id: number) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

describe("payments on the order", () => {
  it("takes an advance before installation, then puts it against the bills as they are raised", async () => {
    const { order, store } = await makeOrder(csm);
    const first = await pay(order.id, 600, { method: "UPI", reference: "ref-1" });
    expect(first.status).toBe(201);
    expect(first.body.figures).toMatchObject({ value: 1000, billed: 0, received: 600, advance: 600, short: 400 });
    expect(await status(order.id)).toBe("Active");

    await prisma.orderStore.update({ where: { id: store.id }, data: { installed_at: new Date() } });
    const a = await bill(order.id, 500);
    expect(a.status).toBe(201);
    expect(Number(a.body.amount_received)).toBe(500);
    const b = await bill(order.id, 500);
    expect(Number(b.body.amount_received)).toBe(100);
    expect(await status(order.id)).toBe("Pending");

    expect((await pay(order.id, 400)).body.figures).toMatchObject({ received: 1000, advance: 0, short: 0, outstanding: 0 });
    expect(await status(order.id)).toBe("PaymentReceived");
  });

  it("never takes more than the order value, nor the same payment twice", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    expect((await pay(order.id, 1000.01)).status).toBe(400);
    expect((await pay(order.id, 0)).status).toBe(400);
    expect((await pay(order.id, -5)).status).toBe(400);
    const both = await Promise.all([pay(order.id, 300, { seen_paid: 0 }), pay(order.id, 300, { seen_paid: 0 })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await pay(order.id, 701)).body.message).toMatch(/Only ₹700 of/);
  });

  it("moves money between bills and lets only the admin take money off", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const a = (await bill(order.id, 400)).body;
    const b = (await bill(order.id, 600)).body;
    await pay(order.id, 500);
    const moved = await as(accounts).post(`/api/orders/${order.id}/payments/move`).send({ from_invoice_id: a.id, to_invoice_id: b.id, amount: 400 });
    expect(moved.status).toBe(200);
    expect(moved.body.bills.map((x: any) => x.received)).toEqual([0, 500]);
    expect(moved.body.figures.received).toBe(500);

    const take = { amount: 200, reason: "Cheque returned" };
    expect((await as(accounts).post(`/api/orders/${order.id}/payments/correct`).send(take)).status).toBe(403);
    const off = await as(admin).post(`/api/orders/${order.id}/payments/correct`).send(take);
    expect(off.body.figures.received).toBe(300);
    expect(off.body.payments.map((p: any) => p.amount)).toEqual([500, -200]);
  });

  it("keeps the order's payments in step with a payment recorded or edited on a bill", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const inv = (await bill(order.id, 1000)).body;
    await as(accounts).put(`/api/orders/${order.id}/invoices/${inv.id}/payment`).send({ amount_received: 300, payment_date: today() });
    await as(accounts).patch(`/api/orders/${order.id}/invoices/${inv.id}/payment-edit`).send({ amount_received: 450 });
    const seen = await as(accounts).get(`/api/orders/${order.id}/payments`);
    expect(seen.body.payments.map((p: any) => p.amount)).toEqual([300, 150]);
    expect(seen.body.figures).toMatchObject({ received: 450, advance: 0 });
  });

  it("finds any order by number, keeps the lists to installed work, and hides money from others", async () => {
    const { order } = await makeOrder(csm);
    const found = await as(accounts).get(`/api/billing/payment-orders?q=${order.order_no}`);
    expect(found.body.orders).toHaveLength(1);
    expect(found.body.orders[0]).toMatchObject({ value: 1000, paid: 0, state: "none" });
    expect((await as(accounts).get(`/api/orders?q=${order.order_no}`)).body.total).toBe(0);
    await pay(order.id, 100);
    expect((await as(accounts).get(`/api/orders?q=${order.order_no}`)).body.total).toBe(1);

    expect((await as(pm).get(`/api/orders/${order.id}`)).body.payments).toEqual([]);
    for (const u of [csm, pm]) expect((await as(u).get(`/api/orders/${order.id}/payments`)).status).toBe(403);
  });

  it("writes off only what was not received when the admin closes an order with an advance", async () => {
    const { order } = await makeOrder(csm);
    await pay(order.id, 250);
    await as(admin).put(`/api/orders/${order.id}/force-close`).send({ remarks: "Other", remarks_other_text: "Stopped" });
    expect(Number((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).write_off_amount)).toBe(750);
    expect((await pay(order.id, 10)).status).toBe(400);
  });
});

describe("bill requests", () => {
  const pdf = Buffer.from("%PDF-1.4 test bill body");
  const ask = (id: number) => as(accounts).post("/api/billing/requests").send({ order_ids: [id] });
  const openFor = (id: number) => prisma.billRequest.findFirstOrThrow({ where: { order_id: id }, orderBy: { id: "desc" } });
  const file = (u: U, id: number, body = pdf) => as(u).post(`/api/billing/requests/${id}/file?name=bill.pdf`).set("Content-Type", "application/pdf").send(body);
  const submit = (id: number, bill_amount: number, invoice_no = uniq("B-")) => as(csm).post(`/api/billing/requests/${id}/submit`).send({ invoice_no, bill_amount, billing_date: today() });

  it("goes from the accountant to the CSM and back, and raises the bill on confirm", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    expect((await ask(order.id)).body.asked).toBe(1);
    expect((await ask(order.id)).body).toMatchObject({ asked: 0, skipped_recent: 1 });
    const r = await openFor(order.id);

    expect((await as(csm).get("/api/billing/requests")).body.requests.some((x: any) => x.id === r.id)).toBe(true);
    expect((await as(other).get("/api/billing/requests")).body.requests.some((x: any) => x.id === r.id)).toBe(false);
    expect((await file(other, r.id)).status).toBe(404);

    expect((await submit(r.id, 1000)).body.message).toMatch(/Attach the bill/);
    expect((await file(csm, r.id, Buffer.from("not a real file at all"))).status).toBe(415);
    expect((await file(csm, r.id)).status).toBe(201);
    expect((await submit(r.id, 1001)).status).toBe(400);
    expect((await submit(r.id, 900)).status).toBe(200);
    expect((await file(csm, r.id)).status).toBe(409);

    expect((await as(accounts).post(`/api/billing/requests/${r.id}/return`).send({})).status).toBe(400);
    expect((await as(accounts).post(`/api/billing/requests/${r.id}/return`).send({ reason: "Amount is wrong" })).status).toBe(200);
    expect((await submit(r.id, 1000, "FINAL-1")).status).toBe(200);
    expect((await as(csm).post(`/api/billing/requests/${r.id}/confirm`)).status).toBe(403);
    expect(await prisma.invoice.count({ where: { order_id: order.id } })).toBe(0);

    const both = await Promise.all([1, 2].map(() => as(accounts).post(`/api/billing/requests/${r.id}/confirm`)));
    expect(both.filter((x) => x.status === 201)).toHaveLength(1);
    const invoices = await prisma.invoice.findMany({ where: { order_id: order.id } });
    expect(invoices.map((i) => i.invoice_no)).toEqual(["FINAL-1"]);
    expect((await prisma.billRequest.findUniqueOrThrow({ where: { id: r.id } })).invoice_id).toBe(invoices[0].id);
    expect((await as(accounts).get(`/api/billing/requests/${r.id}/file`)).status).toBe(200);
  });

  it("does not ask when nothing is installed, or when the CSM has left", async () => {
    const { order } = await makeOrder(csm);
    expect((await ask(order.id)).body.nothing_to_bill).toEqual([order.order_no]);
    const gone = await makeUser("CSM", { is_active: false });
    const { order: orphan } = await makeOrder(gone, { installed: true });
    expect((await ask(orphan.id)).body.no_csm).toEqual([orphan.order_no]);
  });

  it("closes the request when the accountant enters the bill", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await ask(order.id);
    expect((await bill(order.id, 1000)).status).toBe(201);
    expect((await openFor(order.id)).status).toBe("CONFIRMED");
  });

  it("shows the counts, ageing, advances and waiting CSMs on the dashboard", async () => {
    const { order } = await makeOrder(csm);
    await pay(order.id, 250);
    const { order: waiting } = await makeOrder(csm, { installed: true });
    await ask(waiting.id);
    const d = (await as(accounts).get("/api/dashboard/accountant")).body;
    expect(d.advances.some((a: any) => a.id === order.id && a.amount === 250)).toBe(true);
    expect(d.waiting_on_csm.find((c: any) => c.csm_id === csm.id).count).toBeGreaterThan(0);
    expect(d.collected.month).toBeGreaterThanOrEqual(250);
    expect(Object.keys(d.ageing)).toEqual(["not_due", "d30", "d60", "over60"]);
    expect(d.summary).toHaveProperty("overdue_orders");
  });
});
