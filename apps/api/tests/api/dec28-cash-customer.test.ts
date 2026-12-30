import { beforeAll, describe, expect, it } from "vitest";
import { archiveIdleCashCustomers } from "../../src/services/cash-archive";
import { addMasters, as, makeOrder, makeUser, prisma, sharedCash, uniq, clientData } from "./helpers";

/**
 * Cash customers saved as clients of their own (owner, 2026-12-28; the shared one is in
 * dec29-bill-no-bill): their orders wait in
 * Payments from the day they are made; office staff see the phone on the order; idle for three
 * months, they are archived.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, accounts: U;
let n = 0;
const phone = () => `98${String(Date.now()).slice(-6)}${String(++n).padStart(2, "0")}`;

beforeAll(async () => {
  admin = await makeUser("ADMIN", { is_super_admin: true });
  csm = await makeUser("CSM");
  accounts = await makeUser("ACCOUNTS");
  await sharedCash();
  await addMasters({ media: ["Flex"], locations: ["Hyderabad", "Kukatpally", "Miyapur"] });
});

const ask = (name: string, details: object) => as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name, details: { is_cash: true, ...details } });

async function cashOrder(over: object = {}) {
  const client = await prisma.client.create({ data: clientData({ name: uniq("Walkin "), is_cash: true, address: "Kukatpally", contact_number: phone(), ...over }) });
  const made = await makeOrder(csm);
  await prisma.order.update({ where: { id: made.order.id }, data: { client_name: client.name, client_id: client.id } });
  return { client, ...made };
}
const inBills = async (orderId: number, view = "collect") =>
  (await as(accounts).get(`/api/billing/bills?view=${view}`)).body.bills.filter((b: { order_id: number }) => b.order_id === orderId);

describe("a cash customer saved as a client of its own", () => {
  it("is no longer made: the order takes the details instead (owner, 2026-12-29)", async () => {
    const details = { is_cash: true, address: "Kukatpally", contact_number: phone() };
    const asked = await as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name: uniq("Ravi "), details });
    expect(asked.status).toBe(400);
    expect(asked.body.message).toMatch(/Cash Customer/);
    const added = await as(admin).post("/api/master-library/clients").send({ name: uniq("Ravi "), ...details });
    expect(added.status).toBe(400);
  });

  it("does not let an edit take the phone away", async () => {
    const { client } = await cashOrder();
    expect((await as(admin).patch(`/api/master-library/clients/${client.id}`).send({ contact_number: null })).status).toBe(400);
  });

  it("is not in a new order's list, where only the shared one is", async () => {
    const { client } = await cashOrder();
    const list = async (q: string) => (await as(admin).get(`/api/clients?q=${encodeURIComponent(q)}&standard=1`)).body.clients;
    expect(await list(client.name)).toEqual([]);
    expect(await list("cash customer")).toEqual(["Cash Customer"]);
  });
});

describe("payment from the day the order is made", () => {
  it("is in Payments before installation, takes an advance, and gives way to its cash bill", async () => {
    const { client, order, store } = await cashOrder();
    const [row, ...rest] = await inBills(order.id);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({ invoice_id: null, invoice_no: null, is_cash: true, outstanding: 1000, state: "unpaid", cash_contact: { phone: client.contact_number, area: "Kukatpally" } });
    const updates = await as(accounts).get("/api/billing/payment-orders?state=none");
    expect(updates.body.orders.some((o: { id: number }) => o.id === order.id)).toBe(true);
    expect((await as(accounts).get("/api/billing/to-bill")).body.orders.some((o: { id: number }) => o.id === order.id)).toBe(false);

    const today = new Date().toISOString().slice(0, 10);
    const paid = await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 400, paid_on: today });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect((await inBills(order.id))[0]).toMatchObject({ outstanding: 600, state: "part_paid" });

    expect((await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`)).status).toBe(200);
    const after = await inBills(order.id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ bill_amount: 1000, amount_received: 400, outstanding: 600 });
    expect(after[0].invoice_no).toMatch(/^CASH\//);
    const told = await prisma.notification.findFirstOrThrow({ where: { user_id: accounts.id, order_id: order.id } });
    expect(told.title).toMatch(/collect ₹600/);
  });

  it("is closed as paid at installation when all the money came first", async () => {
    const { order, store } = await cashOrder();
    await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 1000, paid_on: new Date().toISOString().slice(0, 10) });
    expect(await inBills(order.id)).toHaveLength(0);
    expect((await inBills(order.id, "paid"))[0]).toMatchObject({ state: "paid", invoice_id: null });
    await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PaymentReceived");
  });
});

describe("the phone on the order", () => {
  it("is shown to office staff, and to nobody else", async () => {
    const { client, order } = await cashOrder();
    for (const role of ["ADMIN", "CSM", "ACCOUNTS", "OPERATIONS_HEAD", "OPERATION_MANAGER", "COST_CONTROL_MANAGER"] as const) {
      const res = await as(await makeUser(role)).get(`/api/orders/${order.id}`);
      expect(res.status, role).toBe(200);
      expect(res.body.cash_contact, role).toEqual({ name: null, phone: client.contact_number, area: "Kukatpally" });
    }
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    const operator = await makeUser("PRODUCTION");
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    for (const u of [operator, await makeUser("DESIGNER"), await makeUser("PRODUCTION_MANAGER")]) {
      const res = await as(u).get(`/api/orders/${order.id}`);
      expect(res.status, u.role).toBe(200);
      expect(JSON.stringify(res.body), u.role).not.toContain(client.contact_number);
    }
  });
});

describe("three months without an order", () => {
  const long = new Date(Date.now() - 100 * 86_400_000);
  const age = (id: number) => prisma.$executeRaw`UPDATE "Client" SET created_at = ${long}, updated_at = ${long} WHERE id = ${id}`;
  const ageOrder = (id: number) => prisma.$executeRaw`UPDATE "Order" SET created_at = ${long}, updated_at = ${long} WHERE id = ${id}`;
  const active = async (id: number) => (await prisma.client.findUniqueOrThrow({ where: { id } })).is_active;

  it("archives an idle cash customer, and no other", async () => {
    const make = (over: object = {}) => prisma.client.create({ data: clientData({ name: uniq("Idle "), is_cash: true, contact_number: phone(), ...over }) });
    const idle = await make({ csm_user_id: csm.id });
    const normal = await make({ is_cash: false });
    const fresh = await make();
    const recent = await cashOrder();
    const open = await cashOrder();
    const closed = await cashOrder();
    await prisma.order.updateMany({ where: { id: { in: [recent.order.id, closed.order.id] } }, data: { status: "Completed" } });
    await ageOrder(open.order.id);
    await ageOrder(closed.order.id);
    for (const c of [idle, normal, recent.client, open.client, closed.client]) await age(c.id);

    const names = await archiveIdleCashCustomers();
    expect(names).toContain(idle.name);
    expect(await active(idle.id)).toBe(false);
    expect(await active(closed.client.id)).toBe(false);
    for (const c of [normal, fresh, recent.client, open.client]) expect(await active(c.id), c.name).toBe(true);
    expect(await prisma.notification.count({ where: { user_id: csm.id, title: { contains: "archived" } } })).toBeGreaterThan(0);
    expect(await archiveIdleCashCustomers()).toEqual([]);
  });
});
