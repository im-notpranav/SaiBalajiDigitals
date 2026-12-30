import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/** The operator's own orders, and pending before completed in every mixed list (owner, 2026-12-24). */

type User = Awaited<ReturnType<typeof makeUser>>;
let csm: User, op: User, other: User, onMachine: User;
let machineId: number;

async function order(user: User | null, done: boolean, status: "Active" | "Completed" = "Active") {
  const { order } = await makeOrder(csm);
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  if (user) await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: user.id, completed: done } });
  if (done) await prisma.orderItem.update({ where: { id: item.id }, data: { production_completed: true } });
  if (status !== "Active") await prisma.order.update({ where: { id: order.id }, data: { status } });
  return { id: order.id as number, itemId: item.id };
}
const ids = (res: any) => res.body.data.map((o: any) => o.id);

beforeAll(async () => {
  [csm, op, other, onMachine] = await Promise.all([makeUser("CSM"), makeUser("PRODUCTION"), makeUser("PRODUCTION"), makeUser("PRODUCTION")]);
  machineId = (await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "CNC" } })).id;
  await prisma.operatorMachine.create({ data: { user_id: onMachine.id, machine_id: machineId } });
});

describe("the operator's orders", () => {
  it("lists pending before completed across pages, and only their own", async () => {
    const pendingOld = await order(op, false);
    const closed = await order(op, true, "Completed");
    const pendingNew = await order(op, false);
    const doneActive = await order(op, true);
    const notMine = await order(other, false);
    const get = (q: string) => as(op).get(`/api/orders?${q}`);

    const all = await get("section=all");
    expect(ids(all)).toEqual([pendingNew.id, pendingOld.id, doneActive.id, closed.id]);
    expect(all.body.total).toBe(4);
    expect(ids(all)).not.toContain(notMine.id);
    // One at a time, and with a page that holds both kinds.
    const single = [];
    for (let p = 1; p <= 4; p++) single.push(...ids(await get(`section=all&limit=1&page=${p}`)));
    expect(single).toEqual(ids(all));
    expect(ids(await get("section=all&limit=3&page=1"))).toEqual(ids(all).slice(0, 3));
    expect(ids(await get("section=all&limit=3&page=2"))).toEqual(ids(all).slice(3));

    expect(ids(await get("section=active"))).toEqual([pendingNew.id, pendingOld.id]);
    expect(ids(await get("section=completed"))).toEqual([doneActive.id, closed.id]);
    // The queue asks for no section and still gets active orders only.
    expect(ids(await get("status=Active"))).not.toContain(closed.id);
  });

  it("opens a finished order they worked on, without money, and nobody else's", async () => {
    const mine = await order(op, true, "Completed");
    const res = await as(op).get(`/api/orders/${mine.id}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/"(rate|amount|total_amount|po_number)"/);
    expect(res.body.stores[0].items.map((i: any) => i.id)).toEqual([mine.itemId]);
    expect((await as(other).get(`/api/orders/${mine.id}`)).status).toBe(403);
  });

  it("opens an order waiting on their machine, with its notes, until it closes", async () => {
    const o = await order(null, false);
    expect((await as(onMachine).get(`/api/orders/${o.id}`)).status).toBe(403);
    await prisma.orderItem.update({ where: { id: o.itemId }, data: { machine_id: machineId } });
    expect((await as(onMachine).get(`/api/orders/${o.id}`)).status).toBe(200);
    expect((await as(onMachine).get(`/api/orders/${o.id}/notes`)).status).toBe(200);
    expect((await as(other).get(`/api/orders/${o.id}/notes`)).status).toBe(403);
    await prisma.order.update({ where: { id: o.id }, data: { status: "Completed" } });
    expect((await as(onMachine).get(`/api/orders/${o.id}`)).status).toBe(403);
  });
});

describe("the CSM's All list", () => {
  it("puts open orders before closed ones", async () => {
    const csm2 = await makeUser("CSM");
    const make = async (status: "Active" | "Completed") => {
      const { order } = await makeOrder(csm2);
      if (status !== "Active") await prisma.order.update({ where: { id: order.id }, data: { status } });
      return order.id as number;
    };
    const a = await make("Active");
    const b = await make("Completed");
    const c = await make("Active");
    expect(ids(await as(csm2).get("/api/orders?section=all"))).toEqual([c, a, b]);
    expect(ids(await as(csm2).get("/api/orders?section=all&limit=2&page=2"))).toEqual([b]);
  });
});
