import { beforeAll, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

let admin: Awaited<ReturnType<typeof makeUser>>, accounts: typeof admin, csm: typeof admin;
beforeAll(async () => {
  admin = await makeUser("ADMIN");
  accounts = await makeUser("ACCOUNTS");
  csm = await makeUser("CSM");
});
const today = () => new Date().toISOString().slice(0, 10);
const bill = (id: number, amount: number) => as(accounts).post(`/api/orders/${id}/invoices`).send({
  invoice_no: uniq("INV"), bill_amount: amount, billing_date: today(), store_ids: [],
});
const advance = (id: number, limit: number, by = admin, reason = "Purchase contract") =>
  as(by).post(`/api/billing/${id}/advance`).send({ limit, reason });

it("requires separate audited advance authority, applies it to edits and protects collections", async () => {
  const { order: { id } } = await makeOrder(csm);
  expect((await bill(id, 100)).status).toBe(400);
  expect((await advance(id, 100, accounts)).status).toBe(403);
  expect((await advance(id, 100, admin, "")).status).toBe(400);
  expect((await advance(id, 1001)).status).toBe(400);
  expect((await advance(id, 300)).status).toBe(200);
  const created = await bill(id, 250);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const iid = created.body.id;
  const edit = (bill_amount: number) => as(accounts).patch(`/api/orders/${id}/invoices/${iid}/billing`).send({ bill_amount });
  expect((await edit(301)).status).toBe(400);
  await prisma.invoice.update({ where: { id: iid }, data: { amount_received: 200 } });
  expect((await edit(199)).status).toBe(400);
  expect((await edit(200)).status).toBe(200);
  expect((await advance(id, 199)).status).toBe(400);
  expect(await prisma.orderChangeLog.count({ where: { order_id: id, field_changed: "Advance billing limit" } })).toBe(1);
});

it("serialises concurrent advances and keeps production open until installed", async () => {
  const { order: { id } } = await makeOrder(csm);
  await advance(id, 600);
  const results = await Promise.all([bill(id, 400), bill(id, 400)]);
  expect(results.filter(r => r.status === 201)).toHaveLength(1);
  await advance(id, 1000);
  expect((await bill(id, 600)).status).toBe(201);
  expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe("Active");
});

it("protects amount-only bills on reversal unless an advance covers them", async () => {
  const { order: { id }, store } = await makeOrder(csm);
  await as(csm).put(`/api/orders/${id}/stores/${store.id}/install`);
  expect((await bill(id, 500)).status).toBe(201);
  const reject = () => as(csm).post(`/api/orders/${id}/stores/${store.id}/reject-install`).send({ reason: "Damaged installation" });
  expect((await reject()).status).toBe(409);
  expect((await advance(id, 500)).status).toBe(200);
  expect((await reject()).status).toBe(200);
});


it("routes existing cash bills to Accounts when installation finishes without billing twice", async () => {
  const { order: { id }, store } = await makeOrder(csm);
  const client = await prisma.client.create({ data: { name: uniq("Cash prior "), is_cash: true } });
  await prisma.order.update({ where: { id }, data: { client_name: client.name, client_id: client.id } });
  await advance(id, 300);
  expect((await bill(id, 300)).status).toBe(201);
  expect((await as(csm).put(`/api/orders/${id}/stores/${store.id}/install`)).status).toBe(200);
  expect(await prisma.invoice.count({ where: { order_id: id } })).toBe(1);
  expect((await bill(id, 700)).status).toBe(409);
  const list = await as(accounts).get("/api/billing/to-bill");
  expect(list.body.orders.find((o: any) => o.id === id)).toMatchObject({ cash_review: true, can_bill_now: 0 });
  const path = `/api/billing/${id}/cash-review`;
  expect((await as(csm).post(path).send({ reason: "checked" })).status).toBe(403);
  expect((await as(accounts).post(path).send({ reason: "checked advance invoice" })).status).toBe(200);
  expect((await bill(id, 700)).status).toBe(201);
});

it("logs a refund before allowing the invoice below the original collection", async () => {
  const { order: { id } } = await makeOrder(csm, { installed: true });
  const iid = (await bill(id, 800)).body.id;
  await prisma.invoice.update({ where: { id: iid }, data: { amount_received: 750, payment_received_at: new Date() } });
  const path = `/api/orders/${id}/invoices/${iid}/payment-edit`;
  const adjustment = { amount_received: 600, correction_reason: "Refund REF001" };
  expect((await as(accounts).patch(path).send(adjustment)).status).toBe(403);
  expect((await as(admin).patch(path).send({ amount_received: 600 })).status).toBe(400);
  expect((await as(admin).patch(path).send(adjustment)).status).toBe(200);
  expect((await as(accounts).patch(`/api/orders/${id}/invoices/${iid}/billing`).send({ bill_amount: 600 })).status).toBe(200);
});

it("lets Accounts correct the number or date, or lower, a bill the installed work no longer covers", async () => {
  const { order: { id } } = await makeOrder(csm);
  const inv = await prisma.invoice.create({ data: { order_id: id, invoice_no: uniq("OLD"), bill_amount: 500, billing_date: new Date() } });
  const edit = (body: object) => as(accounts).patch(`/api/orders/${id}/invoices/${inv.id}/billing`).send(body);
  const invoice_no = uniq("INV");
  const fixed = await edit({ invoice_no });
  expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
  expect(fixed.body.invoice_no).toBe(invoice_no);
  expect((await edit({ bill_amount: 501 })).status).toBe(400);
  expect((await edit({ bill_amount: 400 })).status).toBe(200);
  expect((await edit({ bill_amount: 500 })).status).toBe(400);
});
