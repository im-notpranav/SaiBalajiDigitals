import { beforeAll, describe, expect, it } from "vitest";
import { sendDaySheetReminders } from "../../src/services/day-sheet";
import { addMasters, as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-25: a day sheet for every employee, tax on bills, installing during
 * production, the machine named Others, payment requests the production check wrongly refused,
 * and short client names outside Quotations and Accounts.
 */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, csm: User, om: User, exec: User, operator: User, accounts: User, ccm: User, paster: User;
let others: { id: number };

const DAY = 86_400_000;
const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const itemOf = (orderId: number) => prisma.orderItem.findFirstOrThrow({ where: { order_id: orderId }, orderBy: { id: "asc" }, include: { assignments: true } });
const statusOf = async (id: number) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;
const sheet = async (u: User, query = "") => (await as(u).get(`/api/day-sheets${query}`)).body;
const ask = (orderId: number) =>
  as(csm).post("/api/payment-requests").send({ order_id: orderId, amount: 500, purpose: "Transport", bill_details_required: true, upi_method: "UPI_ID", upi_id: "test@okaxis", idempotency_key: uniq("idem-key-") });

beforeAll(async () => {
  [admin, csm, om, exec, operator, accounts, ccm, paster] = await Promise.all([
    makeUser("ADMIN"), makeUser("CSM"), makeUser("OPERATION_MANAGER"), makeUser("PRODUCTION_MANAGER"),
    makeUser("PRODUCTION"), makeUser("ACCOUNTS"), makeUser("COST_CONTROL_MANAGER"), makeUser("PASTER"),
  ]);
  await onlyActiveCcm(ccm);
  await addMasters({ media: ["Flex"], locations: ["Hyderabad"] });
  others = await prisma.machine.upsert({ where: { branch_id_name: { branch_id: 1, name: "Others" } }, update: { no_production: true }, create: { name: "Others", no_production: true } });
});

describe("day sheets", () => {
  it("lists the day's work and what is unfinished from before, with its ageing", async () => {
    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { created_at: new Date(Date.now() - 3 * DAY) } });
    const row = (await sheet(csm)).rows.find((r: any) => r.kind === "order" && r.ref_id === order.id);
    expect(row).toMatchObject({ order_no: order.order_no, area: "Hyderabad", ageing: 3, done_at: null });
    const before = await sheet(csm, `?day=${istDay(new Date(Date.now() - 4 * DAY))}`);
    expect(before.rows.some((r: any) => r.ref_id === order.id)).toBe(false);
  });

  it("gives an operator their lines", async () => {
    const { order } = await makeOrder(csm);
    const item = await itemOf(order.id);
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    const rows = (await sheet(operator)).rows;
    expect(rows.some((r: any) => r.kind === "line" && r.order_id === order.id)).toBe(true);
    // Never money on a day sheet.
    expect(JSON.stringify(rows)).not.toMatch(/amount|rate/);
  });

  it("keeps each person's remark apart, and the CSM writes the work details", async () => {
    const { order } = await makeOrder(csm);
    expect((await as(csm).put("/api/day-sheets/remark").send({ kind: "order", ref_id: order.id, remark: "Waiting for the logo" })).status).toBe(200);
    expect((await as(csm).put(`/api/day-sheets/orders/${order.id}/work`).send({ work_details: "Two boards" })).status).toBe(200);
    expect((await as(operator).put(`/api/day-sheets/orders/${order.id}/work`).send({ work_details: "No" })).status).toBe(403);
    const seen = (await sheet(admin, `?user=${csm.id}`)).rows.find((r: any) => r.kind === "order" && r.ref_id === order.id);
    expect(seen).toMatchObject({ remark: "Waiting for the logo", work: "Two boards" });
  });

  it("completes only manual jobs, and carries an open one to the next days", async () => {
    const day = istDay(new Date(Date.now() - 2 * DAY));
    const made = await as(paster).post("/api/day-sheets").send({ day, note: "Clean the van" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const entry = async () => (await sheet(paster)).entries.find((e: any) => e.note === "Clean the van");
    const e = await entry();
    expect(e).toMatchObject({ ageing: 2, completed_at: null });
    expect((await as(operator).patch(`/api/day-sheets/${e.id}`).send({ completed: true })).status).toBeGreaterThanOrEqual(403);
    expect((await as(paster).patch(`/api/day-sheets/${e.id}`).send({ completed: true })).status).toBe(200);
    expect((await entry())?.completed_at).toBeTruthy();
  });

  it("is seen by the Admin for anyone, and by nobody else but the Production Manager", async () => {
    expect((await sheet(admin, `?user=${operator.id}`)).person.id).toBe(operator.id);
    expect((await as(om).get(`/api/day-sheets?user=${operator.id}`)).status).toBe(200);
    expect((await as(csm).get(`/api/day-sheets?user=${operator.id}`)).status).toBe(403);
    expect((await as(csm).get("/api/day-sheets/people")).status).toBe(403);
    const people = (await as(admin).get("/api/day-sheets/people")).body.people.map((p: any) => p.id);
    expect(people).toEqual(expect.arrayContaining([csm.id, operator.id, accounts.id, paster.id]));
  });

  it("reminds once, at the time set", async () => {
    const at = new Date(Date.now() + 60_000);
    const note = uniq("Call the store ");
    expect((await as(csm).post("/api/day-sheets").send({ note, remind_at: at.toISOString() })).status).toBe(201);
    const told = () => prisma.notification.count({ where: { user_id: csm.id, body: { contains: note }, link: "daysheet" } });
    await sendDaySheetReminders(new Date());
    expect(await told()).toBe(0);
    await sendDaySheetReminders(new Date(at.getTime() + 1000));
    await sendDaySheetReminders(new Date(at.getTime() + 2000));
    expect(await told()).toBe(1);
  });
});

describe("tax on a bill", () => {
  it("is received with the bill, while the amount before tax is checked against the order", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const bill = await as(accounts).post(`/api/orders/${order.id}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount: 1000, tax_amount: 180, billing_date: today(), store_ids: [] });
    expect(bill.status, JSON.stringify(bill.body)).toBe(201);
    const pay = (amount: number) => as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount, paid_on: today() });
    expect((await pay(1000)).status).toBe(201);
    expect(await statusOf(order.id)).not.toBe("PaymentReceived");
    const seen = (await as(accounts).get(`/api/orders/${order.id}/payments`)).body;
    expect(seen.bills[0]).toMatchObject({ bill_amount: 1000, tax_amount: 180, total: 1180, due: 180 });
    expect((await pay(180)).status).toBe(201);
    // Paid in full, tax included; Accounts closes it.
    expect(await statusOf(order.id)).toBe("PaymentReceived");
  });
});

describe("installing during production", () => {
  it("lets the CSM install a line, closes the operator's work and writes it in the history", async () => {
    const { order } = await makeOrder(csm);
    const item = await itemOf(order.id);
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    expect((await as(om).put(`/api/orders/${order.id}/items/${item.id}/install`)).status).toBe(400);
    const res = await as(csm).put(`/api/orders/${order.id}/items/${item.id}/install`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await itemOf(order.id);
    expect(after).toMatchObject({ production_completed: true });
    expect(after.installed_at).toBeTruthy();
    expect(after.assignments.every((a) => a.completed)).toBe(true);
    expect(await prisma.orderChangeLog.count({ where: { order_id: order.id, field_changed: "Installed during production" } })).toBe(1);
  });
});

describe("the machine named Others", () => {
  it("installs its lines as soon as the order is saved, and production never sees them", async () => {
    const name = uniq("Outside Work ");
    await prisma.media.create({ data: { name } });
    const media = await prisma.media.findUniqueOrThrow({ where: { name } });
    await prisma.user.update({ where: { id: admin.id }, data: { is_super_admin: true } });
    expect((await as(admin).put(`/api/machines/media/${media.id}`).send({ machine_ids: [others.id] })).status).toBe(200);

    const { order, store } = await makeOrder(csm);
    const old = await itemOf(order.id);
    const res = await as(csm).put(`/api/orders/${order.id}`).send({
      items: [
        { id: old.id, media: "Flex", width_inches: 120, height_inches: 120, qty: 1, rate: 10 },
        { store_id: store.id, media: name, width_inches: 24, height_inches: 24, qty: 1, rate: 10 },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id, media: name } });
    expect(line.installed_at).toBeTruthy();
    expect((await itemOf(order.id)).installed_at).toBeNull();
    const seen = await as(exec).get(`/api/orders/${order.id}`);
    expect(JSON.stringify(seen.body)).not.toContain(name);
    const board = await as(exec).get("/api/production/board");
    expect(JSON.stringify(board.body)).not.toContain(name);
  });
});

describe("payment requests and production", () => {
  it("lets the CSM ask while a line is being made, and once it is installed (owner, 2026-12-26)", async () => {
    const { order } = await makeOrder(csm);
    const item = await itemOf(order.id);
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    expect((await ask(order.id)).status).toBe(201);
    expect((await as(csm).put(`/api/orders/${order.id}/items/${item.id}/install`)).status).toBe(200);
    const res = await ask(order.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("counts and lists what Cost Control rejected, and sends the report's requests", async () => {
    await makeBank();
    const { order } = await makeOrder(csm, { produced: true });
    const id = (await ask(order.id)).body.request.id;
    const before = (await as(ccm).get("/api/payment-requests/dashboard")).body.rejected.count;
    expect((await as(ccm).post(`/api/payment-requests/${id}/reject`).send({ note: "Not needed for this order" })).status).toBe(200);
    expect((await as(ccm).get("/api/payment-requests/dashboard")).body.rejected.count).toBe(before + 1);
    const list = await as(ccm).get("/api/payment-requests?status=REJECTED");
    expect(list.body.requests.map((r: any) => r.id)).toContain(id);

    const report = await as(ccm).get(`/api/reports/payments?from=${istDay()}&to=${istDay()}`);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    const data = report.body.data ?? report.body;
    const raised = data.requests.filter((r: any) => r.raised_in);
    expect(raised).toHaveLength(data.kpis.requests);
    expect(raised.filter((r: any) => r.status === "REJECTED")).toHaveLength(data.kpis.rejected);
    expect(raised.find((r: any) => r.request_id === id)).toMatchObject({ status: "REJECTED", order_id: order.id });
  });
});

describe("client names", () => {
  it("lists the pick-list by the name shown", async () => {
    const tag = uniq("Zq");
    await prisma.client.createMany({ data: [{ name: `A ${tag} Private Limited`, short_name: `${tag} Zebra` }, { name: `Z ${tag} Private Limited`, short_name: `${tag} Apple` }] });
    const res = await as(csm).get(`/api/clients?q=${tag}`);
    expect(res.body.options.map((o: any) => o.short_name)).toEqual([`${tag} Apple`, `${tag} Zebra`]);
  });
});
