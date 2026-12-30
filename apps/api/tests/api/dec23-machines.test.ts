import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/** Several machines on one line, all at once (owner, 2026-12-23). */

type User = Awaited<ReturnType<typeof makeUser>>;
let csm: User, pm: User, opA: User, opB: User, opOther: User;
let cnc: { id: number }, uv: { id: number }, epson: { id: number };

const queueOf = async (u: User) => (await as(u).get("/api/production/machine-queue")).body.lines as any[];
const lineOf = (id: number) => prisma.orderItem.findUniqueOrThrow({ where: { id }, include: { parts: { orderBy: { machine_id: "asc" } }, assignments: true } });
const finish = (u: User, orderId: number, itemId: number, done = true) =>
  as(u).patch(`/api/orders/${orderId}/items/${itemId}/complete`).send({ production_completed: done });

async function newLine() {
  const { order } = await makeOrder(csm);
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  return { order, item };
}
const give = (orderId: number, itemId: number, machine_ids: number[], release?: boolean) =>
  as(pm).patch(`/api/orders/${orderId}/items/machine`).send({ item_ids: [itemId], machine_ids, release });

beforeAll(async () => {
  [csm, pm, opA, opB, opOther] = await Promise.all([makeUser("CSM"), makeUser("PRODUCTION_MANAGER"), makeUser("PRODUCTION"), makeUser("PRODUCTION"), makeUser("PRODUCTION")]);
  cnc = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "CNC" } });
  uv = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "UV Machine" } });
  epson = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "Epson" } });
  await prisma.operatorMachine.createMany({
    data: [
      { user_id: opA.id, machine_id: cnc.id },
      { user_id: opB.id, machine_id: uv.id },
      { user_id: opOther.id, machine_id: epson.id },
    ],
  });
});

describe("a line on several machines", () => {
  it("waits on every machine and is produced only when each has finished", async () => {
    const { order, item } = await newLine();
    expect((await give(order.id, item.id, [cnc.id, uv.id])).body).toMatchObject({ updated: 1 });
    expect((await queueOf(opA)).find((l) => l.id === item.id)?.machine_id).toBe(cnc.id);
    expect((await queueOf(opB)).find((l) => l.id === item.id)?.machine_id).toBe(uv.id);
    expect((await queueOf(opOther)).some((l) => l.id === item.id)).toBe(false);

    expect((await as(opA).post(`/api/production/lines/${item.id}/start`).send({})).body).toEqual({ ok: true, taken: true });
    // Taking it on one machine leaves it waiting on the other.
    expect((await queueOf(opA)).some((l) => l.id === item.id)).toBe(false);
    expect((await queueOf(opB)).some((l) => l.id === item.id)).toBe(true);
    expect((await as(opOther).post(`/api/production/lines/${item.id}/start`).send({})).status).toBe(403);

    expect((await finish(opA, order.id, item.id)).body.production_completed).toBe(false);
    expect((await as(opB).post(`/api/production/lines/${item.id}/start`).send({ machine_id: uv.id })).body.taken).toBe(true);
    expect((await finish(opB, order.id, item.id)).body.production_completed).toBe(true);
    expect((await lineOf(item.id)).parts.every((p) => p.completed_at)).toBe(true);

    // Reopening one machine's part reopens the line.
    expect((await finish(opB, order.id, item.id, false)).body.production_completed).toBe(false);
  });

  it("keeps the operator who is working when a machine is added or another taken away", async () => {
    const { order, item } = await newLine();
    await give(order.id, item.id, [cnc.id]);
    expect((await lineOf(item.id)).parts).toHaveLength(0);
    await as(opA).post(`/api/production/lines/${item.id}/start`).send({});
    await give(order.id, item.id, [cnc.id, uv.id]);
    let line = await lineOf(item.id);
    expect(line.parts.find((p) => p.machine_id === cnc.id)?.started_by).toBe(opA.id);
    expect(line.assignments.map((a) => a.user_id)).toEqual([opA.id]);

    // Taking away the machine being worked on needs the extra tick.
    expect((await give(order.id, item.id, [uv.id, epson.id])).body).toMatchObject({ updated: 0, held: 1 });
    await give(order.id, item.id, [cnc.id]);
    line = await lineOf(item.id);
    expect(line.parts).toHaveLength(0);
    expect(line.machine_id).toBe(cnc.id);
    expect((await finish(opA, order.id, item.id)).body.production_completed).toBe(true);
  });

  it("sends back one machine's part and lets the others carry on", async () => {
    const { order, item } = await newLine();
    await give(order.id, item.id, [cnc.id, uv.id]);
    await as(opB).post(`/api/production/lines/${item.id}/start`).send({});
    expect((await as(opA).post(`/api/production/lines/${item.id}/reject`).send({ reason: "Bed too small" })).status).toBe(200);
    const line = await lineOf(item.id);
    expect(line.returned_reason).toBe("Bed too small");
    expect(line.assignments.map((a) => a.user_id)).toEqual([opB.id]);
    expect((await queueOf(opA)).some((l) => l.id === item.id)).toBe(false);
    expect((await finish(opB, order.id, item.id)).body.production_completed).toBe(false);

    // The Production Executive drops that machine: what is left is finished.
    const moved = await as(pm).patch(`/api/production/lines/${item.id}/machine`).send({ machine_ids: [uv.id, epson.id] });
    expect(moved.status).toBe(200);
    expect((await queueOf(opOther)).some((l) => l.id === item.id)).toBe(true);
    await give(order.id, item.id, [uv.id]);
    expect((await lineOf(item.id)).production_completed).toBe(true);
  });

  it("is finished on every machine when the Production Executive completes it", async () => {
    const { order, item } = await newLine();
    await give(order.id, item.id, [cnc.id, uv.id]);
    await as(opA).post(`/api/production/lines/${item.id}/start`).send({});
    const done = await as(pm).patch(`/api/orders/${order.id}/items/${item.id}/complete`).send({ production_completed: true, confirmation_reason: "Seen on the floor" });
    expect(done.body.production_completed).toBe(true);
    expect((await queueOf(opB)).some((l) => l.id === item.id)).toBe(false);
  });

  it("only one operator gets a machine's part", async () => {
    const { order, item } = await newLine();
    await give(order.id, item.id, [cnc.id, uv.id]);
    await prisma.operatorMachine.create({ data: { user_id: opOther.id, machine_id: cnc.id } });
    const got = await Promise.all([opA, opOther].map((u) => as(u).post(`/api/production/lines/${item.id}/start`).send({ machine_id: cnc.id })));
    expect(got.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe("the operator's order", () => {
  it("shows every line and marks the operator's own", async () => {
    const { order, item } = await newLine();
    const { id: _id, ...copy } = item;
    await prisma.orderItem.create({ data: { ...copy, s_no: 2, machine_id: uv.id } });
    expect((await as(opA).get(`/api/orders/${order.id}`)).status).toBe(403);
    await give(order.id, item.id, [cnc.id]);
    await as(opA).post(`/api/production/lines/${item.id}/start`).send({});
    const seen = await as(opA).get(`/api/orders/${order.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.order?.items ?? seen.body.items).toMatchObject([{ id: item.id, mine: true }, { mine: false, on_my_machine: false }]);
    expect(JSON.stringify(seen.body)).not.toContain('"rate"');
  });
});
