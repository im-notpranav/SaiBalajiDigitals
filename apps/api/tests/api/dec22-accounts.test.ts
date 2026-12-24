import { sendBillNudges } from "../../src/services/bill-reminders";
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

  // Lets a bill be reminded again without waiting out the hour.
  const hourPasses = (order_id: number) => prisma.order.update({ where: { id: order_id }, data: { invoice_reminded_at: new Date(Date.now() - 2 * 3_600_000) } });
  const inDays = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
  const promise = (u: U, id: number, expected_on: string, reason = "Client PO pending") => as(u).post(`/api/billing/requests/${id}/promise`).send({ expected_on, reason });
  const asked = async (u: U) => {
    const { order } = await makeOrder(u, { installed: true });
    await ask(order.id);
    await hourPasses(order.id);
    return { order, r: await openFor(order.id) };
  };

  it("reminds every CSM with one note each, and leaves out a bill promised for later", async () => {
    const [x, y] = [await makeUser("CSM"), await makeUser("CSM")];
    const [a, b, later, c] = [await asked(x), await asked(x), await asked(x), await asked(y)];
    expect((await promise(x, later.r.id, inDays(3))).status).toBe(200);
    expect((await as(x).post("/api/billing/requests/remind").send({})).status).toBe(403);

    const res = await as(accounts).post("/api/billing/requests/remind").send({});
    expect(res.status).toBe(200);
    expect(res.body.promised).toBeGreaterThanOrEqual(1);
    const notes = (u: U) => prisma.notification.findMany({ where: { user_id: u.id, title: { startsWith: "Reminder" } } });
    const forX = await notes(x);
    expect(forX).toHaveLength(1);
    expect(forX[0].title).toBe("Reminder: 2 bills needed");
    for (const o of [a, b]) expect(forX[0].body).toContain(o.order.order_no);
    expect(forX[0].body).not.toContain(later.order.order_no);
    expect(await notes(y)).toHaveLength(1);
    expect(await openFor(c.order.id)).toMatchObject({ remind_count: 1 });

    // Within the hour nothing goes out again; a promised bill still can be picked by hand.
    expect((await as(accounts).post("/api/billing/requests/remind").send({ ids: [a.r.id] })).body).toMatchObject({ reminded: 0, skipped_recent: 1 });
    expect((await as(accounts).post("/api/billing/requests/remind").send({ ids: [later.r.id] })).body).toMatchObject({ reminded: 1, csms: 1 });
  });

  it("takes a real date and reason from the CSM only, and forgets it when the bill is sent back", async () => {
    const { r } = await asked(csm);
    expect((await promise(other, r.id, inDays(1))).status).toBe(404);
    for (const bad of [inDays(-1), inDays(31), "2027-02-31", "soon"]) expect((await promise(csm, r.id, bad)).status).toBe(400);
    expect((await promise(csm, r.id, inDays(1), "")).status).toBe(400);
    expect((await promise(csm, r.id, inDays(0))).status).toBe(200);
    const seen = async () => (await as(accounts).get("/api/billing/requests")).body.requests.find((x: any) => x.id === r.id);
    expect(await seen()).toMatchObject({ expected_on: inDays(0), delay_reason: "Client PO pending", promise_missed: false });
    await prisma.billRequest.update({ where: { id: r.id }, data: { expected_on: new Date(inDays(-1)) } });
    expect((await seen()).promise_missed).toBe(true);
    await file(csm, r.id);
    await submit(r.id, 1000);
    expect((await promise(csm, r.id, inDays(1))).status).toBe(409);
    await as(accounts).post(`/api/billing/requests/${r.id}/return`).send({ reason: "Amount is wrong" });
    expect(await seen()).toMatchObject({ status: "RETURNED", expected_on: null, promise_missed: false });
  });

  it("shows a client's bills to its finance backup, and to no other backup", async () => {
    const { order, r } = await asked(csm);
    const client = await prisma.client.create({ data: { name: uniq("Client "), csm_user_id: csm.id, backup_csm_user_id: other.id } });
    await prisma.order.update({ where: { id: order.id }, data: { client_id: client.id } });
    const sees = async () => (await as(other).get("/api/billing/requests")).body.requests.some((x: any) => x.id === r.id);
    expect(await sees()).toBe(false);
    await prisma.client.update({ where: { id: client.id }, data: { backup_finance: true } });
    expect(await sees()).toBe(true);
    expect((await file(other, r.id)).status).toBe(201);
  });

  it("nudges the CSM after two working days and the admin after five, once a day, unless a date is promised", async () => {
    const [x, y] = [await makeUser("CSM"), await makeUser("CSM")];
    const [old, fresh, promised] = [await asked(x), await asked(y), await asked(y)];
    const ago = (n: number) => new Date(Date.now() - n * 86_400_000);
    await prisma.billRequest.update({ where: { id: old.r.id }, data: { created_at: ago(10) } });
    await prisma.billRequest.update({ where: { id: promised.r.id }, data: { created_at: ago(10) } });
    await promise(y, promised.r.id, inDays(2));
    await sendBillNudges();
    await sendBillNudges();
    const notes = (u: U, title: string) => prisma.notification.findMany({ where: { user_id: u.id, title } });
    const mine = await notes(x, "Bills Accounts is waiting for");
    expect(mine).toHaveLength(1);
    expect(mine[0].body).toContain(old.order.order_no);
    expect(await notes(y, "Bills Accounts is waiting for")).toHaveLength(0);
    const told = await notes(admin, "Bills held up with CSMs");
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(`${x.name}: 1`);
    expect(told[0].body).not.toContain(`${y.name}:`);
    expect(await openFor(fresh.order.id)).toMatchObject({ remind_count: 0 });
    expect(await openFor(old.order.id)).toMatchObject({ remind_count: 1 });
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
