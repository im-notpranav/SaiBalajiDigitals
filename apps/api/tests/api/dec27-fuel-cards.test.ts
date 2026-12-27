import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Owner, 2026-12-27: fuel credit cards on vehicles, typed driver names, and the menu's record search. */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, cc: U, pm: U, csm: U, otherCsm: U, driver: U, head: U, operator: U;

beforeAll(async () => {
  [admin, cc, pm, csm, otherCsm, driver, head, operator] = await Promise.all([
    makeUser("ADMIN"), makeUser("COST_CONTROL_MANAGER"), makeUser("OPERATION_MANAGER"), makeUser("CSM"),
    makeUser("CSM"), makeUser("DRIVER"), makeUser("OPERATIONS_HEAD"), makeUser("PRODUCTION"),
  ]);
});

const addCard = async (as_: U, vehicle_ids?: number[]) => {
  const res = await as(as_).post("/api/fuel-cards").send({ bank_name: "HDFC Bank", short_name: uniq("Card "), vehicle_ids });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.card as { id: number; short_name: string; vehicles: { id: number }[] };
};
const addVehicle = async (as_: U, body: object = {}) => {
  const res = await as(as_).post("/api/masters/vehicles").send({ reg_no: uniq("TS"), type: "Van", ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};

describe("fuel cards", () => {
  it("are added by the Admin and Cost Control only", async () => {
    await addCard(admin);
    await addCard(cc);
    const body = { bank_name: "ICICI", short_name: uniq("No ") };
    for (const u of [pm, csm, driver, head]) expect((await as(u).post("/api/fuel-cards").send(body)).status).toBe(403);
    expect((await as(pm).get("/api/fuel-cards")).status).toBe(200);
    for (const u of [csm, driver, head]) expect((await as(u).get("/api/fuel-cards")).status).toBe(403);
  });

  it("need both names, and a short name used once whatever its case", async () => {
    expect((await as(admin).post("/api/fuel-cards").send({ bank_name: "HDFC" })).status).toBe(400);
    expect((await as(admin).post("/api/fuel-cards").send({ short_name: "X" })).status).toBe(400);
    const card = await addCard(admin);
    const again = await as(cc).post("/api/fuel-cards").send({ bank_name: "SBI", short_name: card.short_name.toUpperCase() });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/short name/);
  });

  it("go to many vehicles, and a vehicle holds many cards", async () => {
    const [v1, v2] = [await addVehicle(pm), await addVehicle(admin)];
    const a = await addCard(cc, [v1.id, v2.id]);
    expect(a.vehicles.map((v) => v.id).sort()).toEqual([v1.id, v2.id].sort());
    const b = await addCard(admin);
    // The Production Manager gives a second card on the vehicle's own form.
    const saved = await as(pm).patch(`/api/masters/vehicles/${v1.id}`).send({ card_ids: [a.id, b.id] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.cards.map((c: { id: number }) => c.id)).toEqual([a.id, b.id]);
    // An edit that says nothing about cards leaves them.
    expect((await as(pm).patch(`/api/masters/vehicles/${v1.id}`).send({ notes: "x" })).body.cards).toHaveLength(2);
    // Taking the card off one vehicle leaves it on the other.
    const left = await as(cc).patch(`/api/fuel-cards/${a.id}`).send({ vehicle_ids: [v2.id] });
    expect(left.body.card.vehicles.map((v: { id: number }) => v.id)).toEqual([v2.id]);
    const log = await prisma.auditLog.findFirst({ where: { table_name: "VehicleFuelCard", action: "DELETE", changed_by: cc.id } });
    expect(log).toBeTruthy();
  });

  it("not in use stay where they are but are not given anew", async () => {
    const v = await addVehicle(admin);
    const card = await addCard(admin, [v.id]);
    expect((await as(admin).patch(`/api/fuel-cards/${card.id}`).send({ is_active: false })).status).toBe(200);
    expect((await as(pm).patch(`/api/masters/vehicles/${v.id}`).send({ card_ids: [card.id] })).status).toBe(200);
    const other = await addVehicle(admin);
    expect((await as(pm).patch(`/api/masters/vehicles/${other.id}`).send({ card_ids: [card.id] })).status).toBe(400);
  });
});

describe("a vehicle's driver", () => {
  it("is optional, may be typed, and a login replaces the typed name", async () => {
    expect(await addVehicle(pm)).toMatchObject({ usual_driver_id: null, driver_name: null, cards: [] });
    const v = await addVehicle(pm, { driver_name: "Ramesh" });
    expect(v).toMatchObject({ driver_name: "Ramesh", usual_driver_id: null });
    const linked = await as(pm).patch(`/api/masters/vehicles/${v.id}`).send({ usual_driver_id: driver.id });
    expect(linked.body).toMatchObject({ driver_name: null, usual_driver_id: driver.id });
    const typed = await as(pm).patch(`/api/masters/vehicles/${v.id}`).send({ usual_driver_id: null, driver_name: "Suresh" });
    expect(typed.body).toMatchObject({ driver_name: "Suresh", usual_driver_id: null });
    const none = await as(pm).patch(`/api/masters/vehicles/${v.id}`).send({ usual_driver_id: null, driver_name: null });
    expect(none.body).toMatchObject({ driver_name: null, usual_driver_id: null });
  });
});

describe("record search", () => {
  const kinds = async (u: U, q: string) => {
    const res = await as(u).get(`/api/search?q=${encodeURIComponent(q)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.hits as { kind: string; id: number }[]).map((h) => `${h.kind}:${h.id}`);
  };

  it("finds an order for its own CSM and the office, not another CSM or an unassigned operator", async () => {
    const { order } = await makeOrder(csm);
    const key = `order:${order.id}`;
    for (const u of [csm, admin, head, pm]) expect(await kinds(u, order.order_no)).toContain(key);
    for (const u of [otherCsm, driver, cc, operator]) expect(await kinds(u, order.order_no)).not.toContain(key);
  });

  it("gives each role only the records its pages list", async () => {
    const name = uniq("Zebra ");
    await addMasters({ clients: [name] });
    const client = await prisma.client.update({ where: { name }, data: { csm_user_id: csm.id } });
    expect(await kinds(admin, name)).toEqual([`client:${client.id}`]);
    expect(await kinds(csm, name)).toEqual([`client:${client.id}`]);
    for (const u of [otherCsm, pm, head, cc, driver]) expect(await kinds(u, name)).toEqual([]);

    const v = await addVehicle(admin);
    expect(await kinds(admin, v.reg_no)).toEqual([`vehicle:${v.id}`]);
    expect(await kinds(pm, v.reg_no)).toEqual([`vehicle:${v.id}`]);
    for (const u of [csm, cc, head]) expect(await kinds(u, v.reg_no)).toEqual([]);

    const card = await addCard(cc);
    for (const u of [admin, cc]) expect(await kinds(u, card.short_name)).toEqual([`fuel_card:${card.id}`]);
    expect(await kinds(pm, card.short_name)).toEqual([]);

    // Their orders come too: an order is found by its CSM's name.
    expect(await kinds(admin, csm.username)).toContain(`user:${csm.id}`);
    expect(await kinds(pm, driver.username)).toEqual([`field_staff:${driver.id}`]);
    expect(await kinds(pm, csm.username)).not.toContain(`user:${csm.id}`);
  });

  it("answers nothing for one letter and refuses a client's login", async () => {
    expect(await kinds(admin, "a")).toEqual([]);
    const client = await makeUser("CLIENT");
    expect((await as(client).get("/api/search?q=test")).status).toBe(403);
    expect(await kinds(admin, client.username)).toEqual([]);
  });
});
