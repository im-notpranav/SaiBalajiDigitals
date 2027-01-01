import { randomInt } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, CLIENT_DETAILS, makeOrder, makeUser, prisma, sharedCash, uniq, csmsIn } from "./helpers";

/** Bill and No Bill clients, and the one Cash Customer every CSM shares (owner, 2026-12-29). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, csm2: U, accounts: U;
const MEDIA = uniq("Flex ");
const AREA = uniq("Kukatpally ");
const phone = () => `9${String(randomInt(1e9)).padStart(9, "0")}`;
const person = (over: object = {}) => ({ name: uniq("Ravi "), phone: phone(), area: AREA, ...over });

beforeAll(async () => {
  [admin, csm, csm2, accounts] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS")];
  await addMasters({ media: [MEDIA], locations: [AREA] });
  await sharedCash();
});

const { gstin: GSTIN, ...NO_GSTIN } = CLIENT_DETAILS as typeof CLIENT_DETAILS & { gstin: string };
const add = (body: object) => as(admin).post("/api/master-library/clients").send({ name: uniq("Client "), ...body });
const orderFor = (u: U, client_name: string, over: object = {}) =>
  as(u).post("/api/orders").send({
    client_name,
    date: new Date().toISOString().slice(0, 10),
    stores: [{ store_name: "Main", location: AREA, items: [{ media: MEDIA, width_inches: 120, height_inches: 12, qty: 1, rate: 100 }] }],
    ...over,
  });
const cashOrder = async (u: U, who = person()) => {
  const res = await orderFor(u, "Cash Customer", { cash_customer: who });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.id as number, who };
};
const bills = async (orderId: number) => (await as(accounts).get("/api/billing/bills?view=collect")).body.bills.filter((b: { order_id: number }) => b.order_id === orderId);

describe("Bill or No Bill", () => {
  it("Bill needs the GSTIN; No Bill needs every other detail", async () => {
    expect((await add(NO_GSTIN)).status).toBe(400);
    expect((await add({ ...NO_GSTIN, gstin: GSTIN })).status).toBe(201);
    const none = await add({ ...NO_GSTIN, no_bill: true });
    expect(none.status, JSON.stringify(none.body)).toBe(201);
    expect(none.body.entry).toMatchObject({ no_bill: true, gstin: null, is_cash: false });
    expect(none.body.entry.code).toMatch(/^SBDC/);
    expect(none.body.entry.details_missing).toEqual([]);
    const { contact_number: _left, ...noPhone } = NO_GSTIN as Record<string, unknown>;
    expect((await add({ ...noPhone, no_bill: true })).status).toBe(400);
  });

  it("a CSM asks for a No Bill client, and the approval keeps it so", async () => {
    const name = uniq("Asked ");
    const asked = await as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name, details: { ...NO_GSTIN, no_bill: true } });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const done = await as(admin).post(`/api/master-library/requests/${asked.body.request.id}/approve`).send({});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await prisma.client.findUniqueOrThrow({ where: { name } })).toMatchObject({ no_bill: true, gstin: null });
  });

  it("switching: to No Bill keeps the GSTIN on file, and back to Bill needs one", async () => {
    const billed = (await add({ ...NO_GSTIN, gstin: GSTIN })).body.entry;
    const patch = (id: number, body: object) => as(admin).patch(`/api/master-library/clients/${id}`).send(body);
    expect((await patch(billed.id, { no_bill: true })).body.entry).toMatchObject({ no_bill: true, gstin: GSTIN });
    const none = (await add({ ...NO_GSTIN, no_bill: true })).body.entry;
    expect((await patch(none.id, { no_bill: false })).status).toBe(400);
    expect((await patch(none.id, { no_bill: false, gstin: GSTIN })).body.entry).toMatchObject({ no_bill: false, gstin: GSTIN });
  });

  it("a No Bill order is in Payments when made, takes an advance, and is entered once when installed", async () => {
    const client = await prisma.client.create({ data: { name: uniq("NoBill "), no_bill: true, credit_days: 15 } });
    const { order, store } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: client.name, client_id: client.id } });
    expect((await bills(order.id))[0]).toMatchObject({ invoice_id: null, no_bill: true, is_cash: false, cash_contact: null, outstanding: 1000 });
    const list = (await as(accounts).get("/api/billing/payment-orders?state=none")).body.orders.find((o: { id: number }) => o.id === order.id);
    expect(list).toMatchObject({ not_billed: true, cash_contact: null });
    expect((await as(csm).post("/api/billing/requests").send({ order_id: order.id, note: null })).status).toBe(400);
    const paid = await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 400, paid_on: new Date().toISOString().slice(0, 10) });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);

    expect((await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`)).status).toBe(200);
    const after = await bills(order.id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ no_bill: true, is_cash: false, bill_amount: 1000, amount_received: 400, outstanding: 600 });
    expect(after[0].invoice_no).toMatch(/^NB\//);
    const dayOf = (d: string) => Math.floor((Date.parse(d) + 330 * 60_000) / 86_400_000); // India time
    const days = dayOf(after[0].due_date) - dayOf(after[0].billing_date);
    expect(days).toBe(15);
    expect((await as(accounts).get("/api/billing/to-bill")).body.orders.some((o: { id: number }) => o.id === order.id)).toBe(false);
  });
});

describe("the shared Cash Customer", () => {
  it("is picked by every CSM, and asks who the customer is", async () => {
    for (const u of [csm, csm2]) expect((await as(u).get("/api/clients?q=cash customer&standard=1")).body.clients).toEqual(["Cash Customer"]);
    expect((await orderFor(csm, "Cash Customer")).body.message).toBe("Enter the customer / client name, phone and area.");
    for (const bad of [{ name: "" }, { phone: "12345" }, { phone: "1234567890" }, { area: " " }])
      expect((await orderFor(csm, "Cash Customer", { cash_customer: person(bad) })).status, JSON.stringify(bad)).toBe(400);
    const made = [await cashOrder(csm), await cashOrder(csm2)];
    expect(await prisma.client.count({ where: { name: { in: made.map((m) => m.who.name) } } })).toBe(0);
    expect(await prisma.client.findUniqueOrThrow({ where: { name: "Cash Customer" } })).toMatchObject({ code: null });
    expect((await csmsIn({ name: "Cash Customer" })).csm_user_id).toBeNull();
  });

  it("the order carries the customer's own name for everyone, and the phone for office staff alone", async () => {
    const { id, who } = await cashOrder(csm, person({ phone: `+91 ${phone()}` }));
    const ten = who.phone.slice(-10);
    const mine = (await as(csm).get(`/api/orders/${id}`)).body;
    expect(mine).toMatchObject({ client_name: "Cash Customer", cash_name: who.name, cash_contact: { name: who.name, phone: ten, area: AREA } });
    for (const q of [who.name, ten]) {
      const found = (await as(csm).get(`/api/orders?q=${encodeURIComponent(q)}`)).body.data;
      expect(found.map((o: { id: number }) => o.id), q).toEqual([id]);
      expect(found[0].cash_name).toBe(who.name);
    }
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: id } });
    const operator = await makeUser("PRODUCTION");
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    for (const u of [operator, await makeUser("DESIGNER"), await makeUser("PRODUCTION_MANAGER")]) {
      const res = await as(u).get(`/api/orders/${id}`);
      expect(res.body.cash_name, u.role).toBe(who.name);
      expect(JSON.stringify(res.body), u.role).not.toContain(ten);
    }
  });

  it("is in Payments under that name, and found by name or phone", async () => {
    const { id, who } = await cashOrder(csm);
    expect((await bills(id))[0]).toMatchObject({ is_cash: true, no_bill: false, cash_contact: { name: who.name, phone: who.phone } });
    for (const q of [who.name, who.phone]) {
      const rows = (await as(accounts).get(`/api/billing/payment-orders?state=all&q=${encodeURIComponent(q)}`)).body.orders;
      expect(rows.map((r: { id: number }) => r.id), q).toEqual([id]);
    }
    expect((await as(accounts).get(`/api/orders/${id}/payments`)).body.order.cash_contact.name).toBe(who.name);
  });

  it("the CSM corrects the details; another CSM cannot; the phone is not in the change log", async () => {
    const { id, who } = await cashOrder(csm);
    const next = { ...who, name: uniq("Ramesh "), phone: phone() };
    expect((await as(csm2).patch(`/api/orders/${id}/details`).send({ cash_customer: next })).status).toBe(403);
    expect((await as(csm).patch(`/api/orders/${id}/details`).send({ cash_customer: next })).status).toBe(200);
    expect((await as(csm).get(`/api/orders/${id}`)).body.cash_contact).toEqual({ name: next.name, phone: next.phone, area: AREA });
    const log = await prisma.orderChangeLog.findMany({ where: { order_id: id } });
    expect(log.map((l) => l.field_changed)).toEqual(["Cash Customer"]);
    expect(JSON.stringify(log)).not.toContain(next.phone);
    const own = await prisma.client.create({ data: { name: uniq("Own ") } });
    expect((await as(admin).patch(`/api/orders/${id}/details`).send({ client_name: own.name })).status).toBe(200);
    expect(await prisma.orderCashCustomer.count({ where: { order_id: id } })).toBe(0);
    expect((await as(admin).patch(`/api/orders/${id}/details`).send({ client_name: "Cash Customer" })).status).toBe(400);
  });

  it("cannot be renamed, deleted or merged, even by the Super Admin", async () => {
    const shared = await sharedCash();
    expect((await as(admin).patch(`/api/master-library/clients/${shared.id}`).send({ name: "Walk In" })).status).toBe(409);
    expect((await as(admin).delete(`/api/master-library/clients/${shared.id}`)).status).toBe(409);
  });
});

describe("the admin's Cash Customers list", () => {
  it("has one row a phone and the older saved ones, for admins alone", async () => {
    const who = person();
    await cashOrder(csm, who);
    const { id } = await cashOrder(csm2, { ...who, name: uniq("Ravi New ") });
    const old = await prisma.client.create({ data: { name: uniq("Old Cash "), is_cash: true, contact_number: phone(), address: AREA } });
    const res = await as(admin).get("/api/master-library/cash-customers");
    expect(res.status).toBe(200);
    const rows: { name: string; phone: string; client_id: number | null }[] = res.body.customers;
    const mine = rows.filter((r) => r.phone === who.phone);
    expect(mine).toMatchObject([{ orders: 2, client_id: null, last_order: { id } }]);
    expect((mine[0] as unknown as { csms: string[] }).csms.sort()).toEqual([csm.name, csm2.name].sort());
    expect(rows.find((r) => r.client_id === old.id)).toMatchObject({ name: old.name, orders: 0 });
    expect(rows.some((r) => r.name === "Cash Customer")).toBe(false);
    for (const u of [csm, accounts]) expect((await as(u).get("/api/master-library/cash-customers")).status).toBe(403);
  });
});
