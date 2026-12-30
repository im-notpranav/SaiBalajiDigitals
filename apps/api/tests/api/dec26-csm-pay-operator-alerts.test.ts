import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, CLIENT_DETAILS, makeOrder, makeUser, prisma, uniq, clientData } from "./helpers";

/** A CSM asks for money during production, and operators hear only about their machines (owner, 2026-12-26). */

type User = Awaited<ReturnType<typeof makeUser>>;
let csm: User, paster: User, pm: User, opA: User, opB: User, idle: User;
let cnc: { id: number }, uv: { id: number };
const client = uniq("Alert Client ");
const media = uniq("Alert Media ");

const notes = (u: User, orderId: number) => prisma.notification.findMany({ where: { user_id: u.id, order_id: orderId }, orderBy: { id: "asc" } });
const count = async (orderId: number) => Promise.all([opA, opB, idle].map(async (u) => (await notes(u, orderId)).length));

beforeAll(async () => {
  [csm, paster, pm, opA, opB, idle] = await Promise.all([
    makeUser("CSM"), makeUser("PASTER"), makeUser("PRODUCTION_MANAGER"), makeUser("PRODUCTION"), makeUser("PRODUCTION"), makeUser("PRODUCTION"),
  ]);
  cnc = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "CNC" } });
  uv = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "UV Machine" } });
  await prisma.operatorMachine.createMany({ data: [{ user_id: opA.id, machine_id: cnc.id }, { user_id: opB.id, machine_id: uv.id }] });
  await addMasters({ media: [media], locations: ["Hyderabad"] });
  await prisma.client.create({ data: clientData({ name: client, ...CLIENT_DETAILS, csm_user_id: csm.id }) as any });
  await prisma.media.update({ where: { name: media }, data: { default_machine_id: cnc.id } });
});

describe("payment requests during production", () => {
  async function running() {
    const { order } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: opA.id } as any });
    const day = new Date("2026-12-26");
    await prisma.workJob.create({
      data: {
        order_id: order.id, csm_user_id: csm.id, start_date: day, end_date: day, locality: "LOCAL",
        members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: day, end_date: day, blocks_calendar: false } },
      } as any,
    });
    return order;
  }
  const ask = (u: User, order_id: number, over = {}) =>
    as(u).post("/api/payment-requests").send({
      order_id, amount: 500, purpose: "Material", bill_details_required: true, upi_method: "MOBILE", upi_id: "9876543210", idempotency_key: uniq("idem-key-"), ...over,
    });

  it("a CSM may ask for themselves and for a paster", async () => {
    const order = await running();
    const opts = await as(csm).get(`/api/payment-requests/order-options?q=${order.order_no}`);
    expect(opts.body.orders[0].eligibility.eligible).toBe(true);
    const own = await ask(csm, order.id);
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const forPaster = await ask(csm, order.id, { payee_id: paster.id });
    expect(forPaster.status, JSON.stringify(forPaster.body)).toBe(201);
    expect(forPaster.body.request.payee.id).toBe(paster.id);
  });

  it("a paster asking for themselves still waits for production", async () => {
    expect((await ask(paster, (await running()).id)).status).toBe(409);
  });
});

describe("operator alerts", () => {
  const line = { media, width_inches: 24, height_inches: 24, qty: 1, rate: 10 };

  it("a new order and a new line on it reach only the operators of its machine", async () => {
    const made = await as(csm).post("/api/orders").send({
      client_name: client, date: "2026-12-26",
      stores: [{ store_name: "Store A", location: "Hyderabad", items: [line] }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.id ?? made.body.order.id;
    expect(await count(id)).toEqual([1, 0, 0]);
    expect((await notes(opA, id))[0].title).toContain("1 line on CNC for");

    const saved = await prisma.orderItem.findFirstOrThrow({ where: { order_id: id } });
    const edited = await as(csm).put(`/api/orders/${id}`).send({
      items: [{ ...line, id: saved.id, store_id: saved.order_store_id }, { ...line, store_id: saved.order_store_id }],
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await count(id)).toEqual([2, 0, 0]);
    expect((await notes(opA, id))[1].title).toContain("1 line on CNC");
  });

  it("moving a line tells the new machine's operators once, from either page", async () => {
    const { order } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    const give = (machine_ids: number[]) => as(pm).patch(`/api/orders/${order.id}/items/machine`).send({ item_ids: [item.id], machine_ids });
    const base = await count(order.id);
    expect(base).toEqual([0, 0, 0]);
    expect((await give([cnc.id])).status).toBe(200);
    expect(await count(order.id)).toEqual([1, 0, 0]);
    // The machine board: UV is added, CNC already had it.
    expect((await as(pm).patch(`/api/production/lines/${item.id}/machine`).send({ machine_ids: [cnc.id, uv.id] })).status).toBe(200);
    expect(await count(order.id)).toEqual([1, 1, 0]);
  });
});
