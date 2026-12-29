import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-22, Accounts: payments sit on the order apart from its bills, an advance
 * goes to the oldest bill by itself. Since 2026-12-24 the CSM asks for a bill and Accounts makes it.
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

  it("lists an order not installed yet only when searched, or under Advance held once it has one", async () => {
    const { order, store } = await makeOrder(csm);
    const { order: installed } = await makeOrder(csm, { installed: true });
    const list = async (params: string) => (await as(accounts).get(`/api/billing/payment-orders?${params}`)).body;
    const shows = async (state: string, id = order.id) => (await list(`state=${state}`)).orders.some((o: any) => o.id === id);

    expect(await shows("all", installed.id)).toBe(true);
    for (const state of ["all", "none", "advance"]) expect(await shows(state)).toBe(false);
    expect((await list(`q=${order.order_no}`)).orders).toMatchObject([{ id: order.id, stores_installed: 0 }]);

    const before = (await list("state=all")).counts;
    expect((await pay(order.id, 100)).status).toBe(201);
    expect(await shows("advance")).toBe(true);
    for (const state of ["all", "part"]) expect(await shows(state)).toBe(false);
    expect((await list("state=all")).counts).toEqual({ ...before, advance: before.advance + 1 });
    expect((await list(`q=${order.order_no}&state=part`)).orders).toHaveLength(1);

    await prisma.orderStore.update({ where: { id: store.id }, data: { installed_at: new Date() } });
    for (const state of ["all", "part", "advance"]) expect(await shows(state)).toBe(true);
  });

  it("writes off only what was not received when the admin closes an order with an advance", async () => {
    const { order } = await makeOrder(csm);
    await pay(order.id, 250);
    const boss = await makeUser("ADMIN", { is_super_admin: true });
    await as(boss).put(`/api/orders/${order.id}/force-close`).send({ confirm_order_no: order.order_no, remarks: "Other", remarks_other_text: "Stopped" });
    expect(Number((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).write_off_amount)).toBe(750);
    expect((await pay(order.id, 10)).status).toBe(400);
  });
});

describe("bill requests", () => {
  const pdf = Buffer.from("%PDF-1.4 test bill body");
  const ask = (u: U, order_id: number, note?: string) => as(u).post("/api/billing/requests").send({ order_id, note });
  const openFor = (id: number) => prisma.billRequest.findFirstOrThrow({ where: { order_id: id }, orderBy: { id: "desc" } });
  const file = (u: U, id: number, body = pdf) => as(u).post(`/api/billing/requests/${id}/file?name=bill.pdf`).set("Content-Type", "application/pdf").send(body);
  const make = (u: U, id: number, bill_amount: number, invoice_no = uniq("B-")) => as(u).post(`/api/billing/requests/${id}/bill`).send({ invoice_no, bill_amount, billing_date: today() });
  const line = (order_id: number, order_store_id: number, s_no: number, amount: number, installed = false) =>
    prisma.orderItem.create({ data: { order_id, order_store_id, s_no, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: amount, amount, installed_at: installed ? new Date() : null } });

  it("goes from the CSM to the accountant, who makes the bill the CSM then sees on the order", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    expect((await ask(accounts, order.id)).status).toBe(403);
    expect((await ask(other, order.id)).status).toBe(403);
    expect((await ask(csm, order.id, "Bill to head office")).status).toBe(201);
    const again = await Promise.all([ask(csm, order.id), ask(csm, order.id)]);
    expect(again.map((r) => r.status)).toEqual([409, 409]);
    expect(await prisma.notification.count({ where: { user_id: accounts.id, title: `Bill requested: ${order.order_no}` } })).toBe(1);

    const r = await openFor(order.id);
    const sees = async (u: U) => (await as(u).get("/api/billing/requests")).body.requests.find((x: any) => x.id === r.id);
    expect(await sees(accounts)).toMatchObject({ asked_note: "Bill to head office", can_bill_now: 1000 });
    expect(await sees(csm)).toBeTruthy();
    expect(await sees(other)).toBeUndefined();

    expect((await file(csm, r.id)).status).toBe(403);
    expect((await make(accounts, r.id, 1000)).body.message).toMatch(/Attach the bill/);
    expect((await file(accounts, r.id, Buffer.from("not a real file at all"))).status).toBe(415);
    expect((await file(accounts, r.id)).status).toBe(201);
    expect((await make(csm, r.id, 1000)).status).toBe(403);
    expect((await make(accounts, r.id, 1001)).status).toBe(400);

    const both = await Promise.all([make(accounts, r.id, 1000, "FINAL-1"), make(accounts, r.id, 1000, "FINAL-1")]);
    expect(both.filter((x) => x.status === 201)).toHaveLength(1);
    expect((await prisma.invoice.findMany({ where: { order_id: order.id } })).map((i) => i.invoice_no)).toEqual(["FINAL-1"]);

    const seen = (await as(csm).get(`/api/orders/${order.id}`)).body;
    expect(seen.invoices[0]).toMatchObject({ invoice_no: "FINAL-1", billRequest: { id: r.id, file_name: "bill.pdf" } });
    expect(seen.bill_request).toBeNull();
    expect((await as(csm).get(`/api/billing/requests/${r.id}/file`)).status).toBe(200);
    expect((await as(other).get(`/api/billing/requests/${r.id}/file`)).status).toBe(404);
    expect((await ask(csm, order.id)).status).toBe(400);
  });

  it("can be asked once a single line is installed, for that line alone, and again as more go in", async () => {
    const { order, store } = await makeOrder(csm);
    const second = await line(order.id, store.id, 2, 500);
    const none = await ask(csm, order.id);
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/at least one line/);

    await as(csm).put(`/api/orders/${order.id}/items/${second.id}/install`);
    expect((await as(csm).get(`/api/orders/${order.id}`)).body.bill_ask).toMatchObject({ blocker: null, amount: 500 });
    expect((await ask(csm, order.id)).status).toBe(201);
    const r = await openFor(order.id);
    await file(accounts, r.id);
    expect((await make(accounts, r.id, 501)).status).toBe(400);
    expect((await make(accounts, r.id, 500)).status).toBe(201);
    expect((await ask(csm, order.id)).body.message).toMatch(/billed already/);

    // The billed line cannot be taken back; the rest can still go in and be billed.
    const back = await as(csm).post(`/api/orders/${order.id}/stores/${store.id}/reject-install`).send({ reason: "Torn", item_id: second.id });
    expect(back.status).toBe(409);
    await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect((await ask(csm, order.id)).status).toBe(201);
    const next = await openFor(order.id);
    await file(accounts, next.id);
    expect((await make(accounts, next.id, 1000)).status).toBe(201);
    expect(await status(order.id)).toBe("BillingCompleted");
  });

  it("goes back to the CSM with a reason, or is taken back by the CSM, and can be asked again", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await ask(csm, order.id);
    const r = await openFor(order.id);
    const cancel = (u: U, id: number, body = {}) => as(u).post(`/api/billing/requests/${id}/cancel`).send(body);
    expect((await cancel(accounts, r.id)).status).toBe(400);
    expect((await cancel(other, r.id)).status).toBe(404);
    expect((await cancel(accounts, r.id, { reason: "GST number missing" })).status).toBe(200);
    expect((await cancel(accounts, r.id, { reason: "GST number missing" })).status).toBe(409);
    expect((await as(csm).get(`/api/orders/${order.id}`)).body.bill_ask).toMatchObject({ blocker: null, sent_back: "GST number missing" });
    expect((await ask(csm, order.id)).status).toBe(201);
    expect((await cancel(csm, (await openFor(order.id)).id)).status).toBe(200);
  });

  it("shows a client's bills to its finance backup, who may ask too, and to no other backup", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const client = await prisma.client.create({ data: { name: uniq("Client "), csm_user_id: csm.id, backup_csm_user_id: other.id } });
    await prisma.order.update({ where: { id: order.id }, data: { client_id: client.id } });
    expect((await ask(other, order.id)).status).toBe(403);
    await prisma.client.update({ where: { id: client.id }, data: { backup_finance: true } });
    expect((await as(other).get("/api/billing/to-bill")).body.orders.some((o: any) => o.id === order.id)).toBe(true);
    expect((await ask(other, order.id)).status).toBe(201);
    expect((await as(other).get("/api/billing/requests")).body.requests.some((x: any) => x.order_id === order.id)).toBe(true);
  });

  it("is not needed for a cash customer, whose bill the system makes", async () => {
    const { order, store } = await makeOrder(csm);
    const client = await prisma.client.create({ data: { name: uniq("Cash "), is_cash: true } });
    await prisma.order.update({ where: { id: order.id }, data: { client_id: client.id, client_name: client.name } });
    const second = await line(order.id, store.id, 2, 500);
    await as(csm).put(`/api/orders/${order.id}/items/${second.id}/install`);
    expect((await ask(csm, order.id)).body.message).toMatch(/cash customer/);
  });

  it("reminds each CSM once, about every order whose bill they have not asked for", async () => {
    const [x, y] = [await makeUser("CSM"), await makeUser("CSM")];
    const [a, b, done, c] = [await makeOrder(x, { installed: true }), await makeOrder(x, { installed: true }), await makeOrder(x, { installed: true }), await makeOrder(y, { installed: true })];
    await ask(x, done.order.id);
    const remind = (u: U, order_ids?: number[]) => as(u).post("/api/billing/remind").send({ order_ids });
    expect((await remind(x)).status).toBe(403);
    expect((await as(accounts).get(`/api/billing/payment-orders?state=unasked`)).body.orders.map((o: any) => o.id)).toEqual(expect.arrayContaining([a.order.id, b.order.id, c.order.id]));
    expect((await as(accounts).get(`/api/billing/payment-orders?q=${done.order.order_no}`)).body.orders[0]).toMatchObject({ bill_state: "requested", can_remind: false });

    expect((await remind(accounts, [a.order.id, b.order.id, done.order.id, c.order.id])).body).toMatchObject({ reminded: 3, csms: 2, already_requested: 1 });
    const notes = (u: U) => prisma.notification.findMany({ where: { user_id: u.id, title: { startsWith: "Reminder" } } });
    const forX = await notes(x);
    expect(forX).toHaveLength(1);
    expect(forX[0].title).toBe("Reminder: request 2 bills");
    for (const o of [a, b]) expect(forX[0].body).toContain(o.order.order_no);
    expect(forX[0].body).not.toContain(done.order.order_no);
    expect((await notes(y))[0].link).toBe(`order/${c.order.id}`);

    // Within the hour nothing goes out again, by hand or for everyone.
    expect((await remind(accounts, [a.order.id])).body).toMatchObject({ reminded: 0, skipped_recent: 1 });
    await remind(accounts);
    expect(await notes(x)).toHaveLength(1);

    const gone = await makeUser("CSM", { is_active: false });
    const { order: orphan } = await makeOrder(gone, { installed: true });
    expect((await remind(accounts, [orphan.id])).body.no_csm).toEqual([orphan.order_no]);
  });

  it("closes the request when the accountant enters the bill on the order", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await ask(csm, order.id);
    expect((await bill(order.id, 1000)).status).toBe(201);
    expect((await openFor(order.id)).status).toBe("CONFIRMED");
  });

  it("shows the bills to make, ageing, advances and CSMs who have not asked on the dashboard", async () => {
    const { order } = await makeOrder(csm);
    await pay(order.id, 250);
    await makeOrder(csm, { installed: true });
    const { order: waiting } = await makeOrder(csm, { installed: true });
    await ask(csm, waiting.id);
    const d = (await as(accounts).get("/api/dashboard/accountant")).body;
    expect(d.advances.some((a: any) => a.id === order.id && a.amount === 250)).toBe(true);
    expect(d.not_requested.find((c: any) => c.csm_id === csm.id).count).toBeGreaterThan(0);
    expect(d.bills_to_make).toBeGreaterThan(0);
    expect(d.collected.month).toBeGreaterThanOrEqual(250);
    expect(Object.keys(d.ageing)).toEqual(["not_due", "d30", "d60", "over60"]);
    expect(d.summary).toHaveProperty("overdue_orders");
  });
});
