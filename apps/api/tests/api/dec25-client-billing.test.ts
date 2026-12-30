import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, addMasters, makeOrder, makeUser, prisma, uniq, clientData } from "./helpers";

/**
 * 2026-12-25: clients are numbered SBDC; the client portal shows billing and payments and asks for
 * a bill; a new order tells the client and brings an archived one back; the pending orders and
 * outstanding reports.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U;
let csm: U;
const DAY = 86_400_000;

beforeAll(async () => {
  [admin, csm] = await Promise.all([makeUser("ADMIN"), makeUser("CSM")]);
});

/** A client with its own login, owned by the CSM. */
async function company(over: { is_active?: boolean; is_cash?: boolean } = {}) {
  const client = await prisma.client.create({ data: clientData({ name: uniq("Portal Co "), csm_user_id: csm.id, ...over }) });
  const login = await makeUser("CLIENT");
  await prisma.user.update({ where: { id: login.id }, data: { client_id: client.id } });
  return { client, login };
}
async function orderFor(client: { id: number; name: string }, opts: { installed?: boolean; produced?: boolean } = {}) {
  const { order } = await makeOrder(csm, opts);
  return prisma.order.update({ where: { id: order.id }, data: { client_id: client.id, client_name: client.name }, include: { items: true, stores: true } });
}
const total = (o: { items: { amount: unknown }[] }) => o.items.reduce((s, i) => s + Number(i.amount), 0);

describe("a new order for a client", () => {
  it("brings an archived client back and tells the client's login", async () => {
    const { client, login } = await company({ is_active: false });
    const place = uniq("Place ");
    const media = uniq("Media ");
    await addMasters({ locations: [place], media: [media] });
    const res = await as(csm).post("/api/orders").send({
      client_name: client.name,
      date: new Date().toISOString().slice(0, 10),
      stores: [{ store_name: "Main", location: place, items: [{ media, width_inches: 12, height_inches: 12, qty: 1, rate: 10 }] }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await prisma.client.findUniqueOrThrow({ where: { id: client.id } })).is_active).toBe(true);
    await expect.poll(() => prisma.notification.count({ where: { user_id: login.id, order_id: res.body.id } })).toBe(1);
  });

  it("still shows the archived client on the CSM's pick-list, marked", async () => {
    const { client } = await company({ is_active: false });
    const res = await as(csm).get(`/api/clients?q=${encodeURIComponent(client.name)}`);
    expect(res.body.options).toEqual([expect.objectContaining({ name: client.name, archived: true })]);
  });
});

describe("billing in the client portal", () => {
  it("lists installed work, asks the CSM once, and stops when Accounts has the request", async () => {
    const { client, login } = await company();
    const order = await orderFor(client, { installed: true });
    const list = async () => (await as(login).get("/api/client-portal/orders/billing")).body.orders;
    expect(await list()).toEqual([expect.objectContaining({ id: order.id, state: "ready", can_ask: true })]);
    expect(JSON.stringify(await list())).not.toMatch(/rate|amount|value/);

    const ask = () => as(login).post(`/api/client-portal/orders/${order.id}/request-bill`).send({ note: "By Friday" });
    expect((await ask()).status).toBe(201);
    expect((await ask()).status).toBe(409);
    expect((await list())[0]).toMatchObject({ state: "asked", can_ask: false });
    const told = await prisma.notification.findMany({ where: { user_id: csm.id, order_id: order.id, title: { contains: "asks for the bill" } } });
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toContain("By Friday");

    const seen = await as(csm).get(`/api/orders/${order.id}`);
    expect(seen.body.bill_ask).toMatchObject({ client_note: "By Friday" });
    expect(seen.body.bill_ask.client_asked_at).toBeTruthy();
    const row = (await as(csm).get("/api/billing/to-bill")).body.orders.find((r: { id: number }) => r.id === order.id);
    expect(row.client_asked_at).toBeTruthy();

    await prisma.billRequest.create({ data: { order_id: order.id, csm_id: csm.id, asked_by: csm.id } });
    expect((await list())[0]).toMatchObject({ state: "preparing", can_ask: false });
  });

  it("refuses an order with nothing installed, and another client's order", async () => {
    const { client, login } = await company();
    const open = await orderFor(client);
    expect((await as(login).post(`/api/client-portal/orders/${open.id}/request-bill`).send({})).status).toBe(409);
    const other = await orderFor((await company()).client, { installed: true });
    expect((await as(login).post(`/api/client-portal/orders/${other.id}/request-bill`).send({})).status).toBe(404);
  });
});

describe("payments in the client portal", () => {
  it("shows the client's own bills with tax, paid and balance, and counts them", async () => {
    const { client, login } = await company();
    const order = await orderFor(client, { installed: true });
    await orderFor(client);
    const value = total(order);
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV"), bill_amount: value, tax_amount: 18, amount_received: 10, billing_date: new Date() } });
    const stranger = await orderFor((await company()).client, { installed: true });
    await prisma.invoice.create({ data: { order_id: stranger.id, invoice_no: uniq("INV"), bill_amount: 5 } });

    const res = await as(login).get("/api/client-portal/orders/payments");
    expect(res.status).toBe(200);
    expect(res.body.bills).toHaveLength(1);
    expect(res.body.bills[0]).toMatchObject({ order_id: order.id, amount: value + 18, paid: 10, due: value + 8, state: "part_paid" });
    const { summary } = (await as(login).get("/api/client-portal/orders")).body;
    expect(summary).toMatchObject({ orders: 2, in_progress: 1, billing: 0, payments: 1, due: value + 8 });
  });

  it("is for client logins only", async () => {
    for (const path of ["billing", "payments"]) expect((await as(csm).get(`/api/client-portal/orders/${path}`)).status).toBe(403);
  });
});

describe("client numbers", () => {
  it("come with the client login list and its client options", async () => {
    const client = await prisma.client.create({ data: { name: uniq("Numbered "), code: uniq("SBDC") } });
    const login = await makeUser("CLIENT");
    await prisma.user.update({ where: { id: login.id }, data: { client_id: client.id } });
    const { logins } = (await as(admin).get("/api/client-portal/logins")).body;
    expect(logins.find((l: { id: number }) => l.id === login.id).client.code).toBe(client.code);
    const { clients } = (await as(admin).get("/api/quotations/options")).body;
    expect(clients.find((c: { id: number }) => c.id === client.id).code).toBe(client.code);
  });
});

describe("pending orders report", () => {
  it("gives one row for each stage of an order, with its own days", async () => {
    const { client } = await company();
    const order = await orderFor(client);
    const store = order.stores[0]!;
    const base = order.items[0]!;
    const ago = (d: number) => new Date(Date.now() - d * DAY);
    await prisma.orderItem.deleteMany({ where: { order_id: order.id } });
    const line = (s_no: number, over: object) => ({
      order_id: order.id, order_store_id: store.id, s_no, media: base.media, width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 100, amount: 100, ...over,
    });
    await prisma.orderItem.createMany({
      data: [
        ...[1, 2, 3].map((n) => line(n, { started_at: ago(2) })),
        ...[4, 5, 6].map((n) => line(n, { started_at: ago(9), production_completed: true, production_completed_at: ago(5) })),
        ...[7, 8, 9].map((n) => line(n, { production_completed: true, production_completed_at: ago(9), installed_at: ago(n) })),
      ],
    });
    const [machine] = await Promise.all([prisma.machine.create({ data: { name: uniq("Press ") } })]);
    await prisma.orderItem.updateMany({ where: { order_id: order.id, s_no: { in: [1, 2, 3] } }, data: { machine_id: machine.id } });

    const res = await as(admin).get(`/api/reports/pending?client=${encodeURIComponent(client.name)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = Object.fromEntries(res.body.rows.map((r: { stage: string }) => [r.stage, r]));
    expect(res.body.rows).toHaveLength(3);
    expect(rows.Production).toMatchObject({ lines: 3, order_lines: 9, days: 2, amount: 300 });
    expect(rows.Installation).toMatchObject({ lines: 3, days: 5 });
    expect(rows.Billing).toMatchObject({ lines: 3, days: 9, status: "Bill not requested" });

    // The bill for the installed lines takes the billing row away; the rest is still pending.
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV"), bill_amount: 300 } });
    const after = await as(admin).get(`/api/reports/pending?client=${encodeURIComponent(client.name)}`);
    expect(after.body.rows.map((r: { stage: string }) => r.stage)).toEqual(["Production", "Installation"]);
  });
});

describe("outstanding report", () => {
  it("lists unpaid bills by invoice date and downloads as Excel", async () => {
    const { client } = await company();
    const order = await orderFor(client, { installed: true });
    const invoice_no = uniq("INV");
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no, bill_amount: 1000, tax_amount: 180, amount_received: 200, billing_date: new Date(Date.now() - 40 * DAY) } });
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("PAID"), bill_amount: 50, amount_received: 50 } });
    const q = `client=${encodeURIComponent(client.name)}`;
    const res = await as(admin).get(`/api/reports/outstanding?${q}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({ order_no: order.order_no, invoice_no, invoice_amount: 1180, advance_received: 200, to_receive: 980, days: 40, bucket: "31–60" });

    const file = await as(admin).get(`/api/reports/outstanding/export?${q}`).buffer(true).parse((r, done) => {
      const parts: Buffer[] = [];
      r.on("data", (c: Buffer) => parts.push(c));
      r.on("end", () => done(null, Buffer.concat(parts)));
    });
    expect(file.headers["content-disposition"]).toContain("outstanding_");
    const [row] = xlsx.utils.sheet_to_json<Record<string, unknown>>(xlsx.read(file.body).Sheets.Outstanding!);
    expect(row).toMatchObject({ "Order No": order.order_no, "Invoice No": invoice_no, "Invoice Amount": 1180, "Advance Received": 200, "Total To Be Received": 980, "Ageing (Days)": 40 });
  });

  it("both are for the Admin and the Operations Head", async () => {
    const [head, pm, accounts] = await Promise.all([makeUser("OPERATIONS_HEAD"), makeUser("OPERATION_MANAGER"), makeUser("ACCOUNTS")]);
    for (const tab of ["pending", "outstanding"]) {
      expect((await as(head).get(`/api/reports/${tab}`)).status).toBe(200);
      for (const u of [pm, accounts, csm]) expect((await as(u).get(`/api/reports/${tab}`)).status).toBe(403);
    }
  });
});

describe("order amounts", () => {
  it("reach the Admin, CSM, Accountant, Cost Control and Operations Head, and nobody else", async () => {
    const { client } = await company();
    const order = await orderFor(client, { produced: true });
    const hasMoney = (body: unknown) => /"(rate|amount|total_amount)":\s*"?\d/.test(JSON.stringify(body));
    for (const role of ["ADMIN", "ACCOUNTS", "COST_CONTROL_MANAGER", "OPERATIONS_HEAD", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "DESIGNER", "PRODUCTION"] as const) {
      const u = await makeUser(role);
      const res = await as(u).get(`/api/orders/${order.id}`);
      const may = ["ADMIN", "ACCOUNTS", "COST_CONTROL_MANAGER", "OPERATIONS_HEAD"].includes(role);
      if (may) expect(res.status, role).toBe(200);
      expect(res.status === 200 && hasMoney(res.body), role).toBe(may);
    }
    expect(hasMoney((await as(csm).get(`/api/orders/${order.id}`)).body)).toBe(true);
  });
});
