import { randomInt } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, CLIENT_DETAILS, makeUser, prisma, sharedCash, uniq } from "./helpers";

/** The admin corrects a cash customer, and moves one to a client (owner, 2026-12-31). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U, csm: U, accounts: U;
const MEDIA = uniq("Flex ");
const AREA = uniq("Kukatpally ");
const LIST = "/api/master-library/cash-customers";
const phone = () => `9${String(randomInt(1e9)).padStart(9, "0")}`;
const person = (over: object = {}) => ({ name: uniq("Ravi "), phone: phone(), area: AREA, ...over });

beforeAll(async () => {
  [boss, admin, csm, accounts] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("ACCOUNTS")];
  await addMasters({ media: [MEDIA], locations: [AREA] });
  await sharedCash();
});

async function cashOrder(who = person()) {
  const res = await as(csm).post("/api/orders").send({
    client_name: "Cash Customer",
    cash_customer: who,
    date: new Date().toISOString().slice(0, 10),
    stores: [{ store_name: "Main", location: AREA, items: [{ media: MEDIA, width_inches: 120, height_inches: 12, qty: 1, rate: 100 }] }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.id as number, who };
}
const install = async (id: number) => {
  const store = await prisma.orderStore.findFirstOrThrow({ where: { order_id: id } });
  expect((await as(csm).put(`/api/orders/${id}/stores/${store.id}/install`)).status).toBe(200);
};
const rowsOf = async (phoneNo: string) => (await as(admin).get(LIST)).body.customers.filter((c: { phone: string }) => c.phone === phoneNo);

describe("editing a cash customer", () => {
  it("changes every order of that phone, and nobody else's", async () => {
    const { id, who } = await cashOrder();
    const second = await cashOrder({ ...who, name: uniq("Ravi Old ") });
    const other = await cashOrder();
    const next = person();
    const res = await as(admin).patch(`${LIST}/${id}`).send({ ...next, phone: `+91 ${next.phone}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.orders).toBe(2);
    for (const o of [id, second.id]) expect((await as(csm).get(`/api/orders/${o}`)).body.cash_contact).toEqual(next);
    expect((await as(csm).get(`/api/orders/${other.id}`)).body.cash_contact).toEqual(other.who);
    expect(await rowsOf(who.phone)).toEqual([]);
    expect(await rowsOf(next.phone)).toMatchObject([{ name: next.name, orders: 2 }]);
    expect(await prisma.auditLog.count({ where: { table_name: "OrderCashCustomer", record_id: id, action: "UPDATE", changed_by: admin.id } })).toBe(1);
  });

  it("refuses bad details, an unknown customer and everyone but an admin", async () => {
    const { id, who } = await cashOrder();
    for (const bad of [{ name: "" }, { phone: "12345" }, { area: " " }]) expect((await as(admin).patch(`${LIST}/${id}`).send({ ...who, ...bad })).status, JSON.stringify(bad)).toBe(400);
    for (const none of ["999999999", "abc", "0"]) expect((await as(admin).patch(`${LIST}/${none}`).send(who)).status, none).toBe(404);
    for (const u of [csm, accounts]) {
      expect((await as(u).patch(`${LIST}/${id}`).send(who)).status).toBe(403);
      expect((await as(u).post(`${LIST}/${id}/move`).send({ client_id: 1 })).status).toBe(403);
    }
  });
});

describe("moving a cash customer to a client", () => {
  it("moves all their orders; a cash bill stays, and an order with no bill goes to billing", async () => {
    const { id: billed, who } = await cashOrder();
    const { id: open } = await cashOrder(who);
    const other = await cashOrder();
    await install(billed);
    const bill = await prisma.invoice.findFirstOrThrow({ where: { order_id: billed } });
    expect(bill.invoice_no).toMatch(/^CASH\//);

    const added = await as(boss).post("/api/master-library/clients").send({ name: uniq("Ravi Traders "), ...CLIENT_DETAILS });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const client = added.body.entry as { id: number; name: string };
    const res = await as(admin).post(`${LIST}/${open}/move`).send({ client_id: client.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ client: client.name, orders: 2 });

    expect(await prisma.order.findMany({ where: { id: { in: [billed, open] } }, select: { client_id: true, client_name: true } })).toEqual(Array(2).fill({ client_id: client.id, client_name: client.name }));
    expect((await as(csm).get(`/api/orders/${open}`)).body).toMatchObject({ client_name: client.name, cash_name: null, cash_contact: null });
    expect(await rowsOf(who.phone)).toEqual([]);
    expect(await rowsOf(other.who.phone)).toHaveLength(1);
    expect(await prisma.invoice.findMany({ where: { order_id: billed } })).toEqual([bill]);
    const kept = await prisma.auditLog.findFirstOrThrow({ where: { table_name: "OrderCashCustomer", record_id: open, action: "MOVE" } });
    expect(kept.old_data).toMatchObject({ orders: [{ order_id: open, ...who }, { order_id: billed, ...who }] });

    // Installed after the move: Accounts bills it, not the system.
    await install(open);
    expect(await prisma.invoice.count({ where: { order_id: open } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: open } })).status).toBe("Installed");
    expect((await as(admin).post(`${LIST}/${open}/move`).send({ client_id: client.id })).status).toBe(404);
  });

  it("refuses a cash, archived or missing client, and changes nothing", async () => {
    const { id, who } = await cashOrder();
    const archived = await prisma.client.create({ data: { name: uniq("Gone "), is_active: false } });
    const oldCash = await prisma.client.create({ data: { name: uniq("Old Cash "), is_cash: true } });
    for (const [client_id, status] of [[(await sharedCash()).id, 409], [oldCash.id, 409], [archived.id, 409], [999999999, 404], ["x", 400]] as const)
      expect((await as(admin).post(`${LIST}/${id}/move`).send({ client_id })).status, String(client_id)).toBe(status);
    expect((await as(csm).get(`/api/orders/${id}`)).body).toMatchObject({ client_name: "Cash Customer", cash_contact: who });
  });

  it("folds one saved as a client into another, or makes it a client of its own", async () => {
    const saved = () => prisma.client.create({ data: { name: uniq("Old Cash "), is_cash: true, contact_number: phone(), address: AREA } });
    const [a, b] = [await saved(), await saved()];
    const keep = await prisma.client.create({ data: { name: uniq("Keep ") } });
    const { id } = await cashOrder();
    await prisma.orderCashCustomer.delete({ where: { order_id: id } });
    await prisma.order.update({ where: { id }, data: { client_name: a.name, client_id: a.id } });
    expect((await as(boss).post("/api/master-library/merge").send({ kind: "CLIENT", keep_id: keep.id, merge_ids: [a.id] })).status).toBe(200);
    expect(await prisma.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ client_id: keep.id, client_name: keep.name });
    expect(await prisma.client.count({ where: { id: a.id } })).toBe(0);

    const own = await as(boss).patch(`/api/master-library/clients/${b.id}`).send({ is_cash: false, gstin: CLIENT_DETAILS.gstin });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.entry.code).toMatch(/^SBDC/);
    expect((await as(admin).get(LIST)).body.customers.some((c: { client_id: number }) => c.client_id === b.id)).toBe(false);
  });
});
