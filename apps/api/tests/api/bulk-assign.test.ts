import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

let csm: Awaited<ReturnType<typeof makeUser>>;
let manager: Awaited<ReturnType<typeof makeUser>>;
let teamA: Awaited<ReturnType<typeof makeUser>>;
let teamB: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  csm = await makeUser("CSM");
  manager = await makeUser("PRODUCTION_MANAGER");
  teamA = await makeUser("PRODUCTION");
  teamB = await makeUser("PRODUCTION");
});

/** An order with `n` items, all of the given media. */
async function orderWithItems(n: number, media = "Flex") {
  const { order, store } = await makeOrder(csm);
  await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { media } });
  for (let i = 2; i <= n; i++) {
    await prisma.orderItem.create({
      data: {
        order_id: order.id, order_store_id: store.id, s_no: i, media,
        width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 10, amount: 10,
      },
    });
  }
  const items = await prisma.orderItem.findMany({ where: { order_id: order.id }, orderBy: { s_no: "asc" } });
  return { order, items };
}

it("records who performed and who confirmed each assignment, with a reason", async () => {
  const { order, items } = await orderWithItems(2);
  const op = await makeUser("CSM");
  await prisma.user.update({ where: { id: op.id }, data: { extra_roles: ["PRODUCTION"] } });
  await prisma.orderItemAssignment.createMany({ data: [teamA.id, teamB.id].map(user_id => ({ order_item_id: items[0]!.id, user_id })) });
  const uri = "/api/orders/" + order.id + "/items/" + items[0]!.id + "/complete";
  expect((await as(manager).patch(uri).send({production_completed:true})).status).toBe(400);
  const mine = await as(teamA).patch(uri).send({production_completed:true});
  expect(mine.status).toBe(200);
  expect(mine.body).not.toHaveProperty("rate");
  expect((await prisma.orderItemAssignment.count({ where: {order_item_id:items[0]!.id,completed:true} }))).toBe(1);
  const res = await as(manager).post("/api/orders/production/complete").send({
    orders: [{order_id:order.id}], confirmation_reason:"Shift handover", unassigned_worker_id:op.id,
  });
  expect(res.status).toBe(200);
  const records = await prisma.orderItemAssignment.findMany({ where: { order_item_id: { in: items.map(i => i.id) } } });
  expect(records.find(a=>a.user_id===teamA.id)?.confirmed_by).toBe(teamA.id);
  for (const id of [teamB.id,op.id]) expect(records.find(a=>a.user_id===id)).toMatchObject({
    completed:true, confirmed_by:manager.id, confirmation_reason:"Shift handover",
  });
});

const teamsOn = async (itemId: number) =>
  (await prisma.orderItemAssignment.findMany({ where: { order_item_id: itemId } })).map((a) => a.user_id).sort();

describe("PATCH /api/orders/:orderId/items/machine", () => {
  let first: number, second: number;
  const move = (orderId: number, body: object, who = manager) => as(who).patch(`/api/orders/${orderId}/items/machine`).send(body);
  beforeAll(async () => {
    [first, second] = (await Promise.all(["M1 ", "M2 "].map((n) => prisma.machine.create({ data: { name: uniq(n) } })))).map((m) => m.id) as [number, number];
    await prisma.operatorMachine.createMany({ data: [first, second].map((machine_id) => ({ user_id: teamA.id, machine_id })) });
  });

  it("puts every chosen line in the machine's queue, dated, for each of its operators", async () => {
    const { order, items } = await orderWithItems(4);
    const res = await move(order.id, { item_ids: items.map((i) => i.id), machine_id: first });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ updated: 4, held: 0, finished: 0 });

    const queue = await as(teamA).get("/api/production/machine-queue");
    const lines = queue.body.lines.filter((l: any) => l.order.id === order.id);
    expect(lines).toHaveLength(4);
    expect(Math.abs(Date.now() - new Date(lines[0].machine_assigned_at).getTime())).toBeLessThan(60_000);
    // Nobody is named on a line until an operator starts it, and each operator hears once.
    expect(await teamsOn(items[0]!.id)).toEqual([]);
    const notes = await prisma.notification.findMany({ where: { user_id: teamA.id, order_id: order.id } });
    expect(notes).toHaveLength(1);
    expect(await prisma.notification.count({ where: { user_id: teamB.id, order_id: order.id } })).toBe(0);
  });

  it("leaves finished lines, and lines an operator has unless they are released", async () => {
    const { order, items } = await orderWithItems(3);
    await prisma.orderItemAssignment.create({ data: { order_item_id: items[0]!.id, user_id: teamB.id } });
    await prisma.orderItem.update({ where: { id: items[1]!.id }, data: { production_completed: true } });
    const all = { item_ids: items.map((i) => i.id), machine_id: second };
    expect((await move(order.id, all)).body).toEqual({ updated: 1, held: 1, finished: 1 });
    expect(await teamsOn(items[0]!.id)).toEqual([teamB.id]);

    expect((await move(order.id, { ...all, item_ids: [items[0]!.id], release: true })).body).toMatchObject({ updated: 1, held: 0 });
    expect(await teamsOn(items[0]!.id)).toEqual([]);
  });

  it("puts a line that was sent back into the queue again, even on the same machine", async () => {
    const { order, items } = await orderWithItems(1);
    const line = { item_ids: [items[0]!.id], machine_id: first };
    await move(order.id, line);
    expect((await as(teamA).post(`/api/production/lines/${items[0]!.id}/reject`).send({ reason: "Wrong media" })).status).toBe(200);
    expect((await move(order.id, line)).body.updated).toBe(1);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: items[0]!.id } })).returned_at).toBeNull();
  });

  it("refuses a line from another order, a machine that is off, and other roles", async () => {
    const { order, items } = await orderWithItems(1);
    const other = await orderWithItems(1);
    const off = await prisma.machine.create({ data: { name: uniq("Off "), is_active: false } });
    expect((await move(order.id, { item_ids: [other.items[0]!.id], machine_id: first })).status).toBe(404);
    expect((await move(order.id, { item_ids: [items[0]!.id], machine_id: off.id })).status).toBe(400);
    expect((await move(order.id, { item_ids: [items[0]!.id], machine_id: first }, csm)).status).toBe(403);
  });
});

describe("the Designer", () => {
  let designer: Awaited<ReturnType<typeof makeUser>>;
  beforeAll(async () => {
    designer = await makeUser("DESIGNER");
  });

  it("sees every order without its money, and nothing else of the order system", async () => {
    const { order } = await orderWithItems(1);
    const list = await as(designer).get(`/api/orders?q=${order.order_no}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).not.toHaveProperty("total_amount");
    expect(list.body.data[0].items[0]).not.toHaveProperty("rate");
    const one = await as(designer).get(`/api/orders/${order.id}`);
    expect(one.status).toBe(200);
    expect(one.body).not.toHaveProperty("billing");
    expect((await as(designer).get("/api/orders/export")).status).toBe(403);
    expect((await as(designer).patch(`/api/orders/${order.id}/details`).send({})).status).toBe(403);
  });

  it("sets one location, which the operator gets with the work", async () => {
    const { order, items } = await orderWithItems(1);
    const set = (path: string | null, who = designer) => as(who).put(`/api/orders/${order.id}/design`).send({ path });
    const res = await set('  "\\\\SERVER\\Designs\\Job 12"  ');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order.design_path).toBe("\\\\SERVER\\Designs\\Job 12");
    expect((await set("one\ntwo")).status).toBe(400);
    expect((await set("x", csm)).status).toBe(403);

    await prisma.orderItemAssignment.create({ data: { order_item_id: items[0]!.id, user_id: teamA.id } });
    expect((await as(teamA).get(`/api/orders/${order.id}`)).body.design_path).toBe("\\\\SERVER\\Designs\\Job 12");
    expect((await as(designer).get(`/api/orders?q=${order.order_no}&design=set`)).body.data).toHaveLength(1);
    expect((await as(designer).get(`/api/orders?q=${order.order_no}&design=missing`)).body.data).toHaveLength(0);
    const dash = await as(designer).get("/api/dashboard/designer");
    expect(dash.status).toBe(200);
    expect(dash.body.recent[0].id).toBe(order.id);
    expect((await set(null)).body.order.design_path).toBeNull();
  });
});

it("counts flagged and unassigned items apart when completing in bulk", async () => {
  const { order, items } = await orderWithItems(3);
  await prisma.orderItemAssignment.create({ data: { order_item_id: items[0]!.id, user_id: teamA.id } });
  await prisma.orderItem.update({ where: { id: items[1]!.id }, data: { is_flagged: true } });
  const res = await as(manager).post("/api/orders/production/complete").send({ orders: [{ order_id: order.id }], confirmation_reason: "Shift end" });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ items: 1, skipped_flagged: 1, skipped_unassigned: 1 });
});
