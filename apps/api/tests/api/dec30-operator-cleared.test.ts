import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Once an order is marked complete, its work leaves the operator's screen (owner, 2026-12-30). */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, operator: U, machineId: number;

beforeAll(async () => {
  csm = await makeUser("CSM");
  operator = await makeUser("PRODUCTION");
  machineId = (await prisma.machine.create({ data: { name: uniq("Press ") } })).id;
  await prisma.operatorMachine.create({ data: { user_id: operator.id, machine_id: machineId } });
});

const queued = async (orderId: number) =>
  ((await as(operator).get("/api/production/my-queue")).body.lines as { order: { id: number } }[]).filter((l) => l.order.id === orderId).length;
const listed = async (orderId: number) =>
  ((await as(operator).get("/api/orders?status=Active&limit=200")).body.data as { id: number }[]).some((o) => o.id === orderId);

/** One line given to the operator by name, and one waiting on their machine. */
async function givenOrder() {
  const { order, store } = await makeOrder(csm);
  const line = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  await prisma.orderItemAssignment.create({ data: { order_item_id: line.id, user_id: operator.id } });
  await prisma.orderItem.create({
    data: { order_id: order.id, order_store_id: store.id, s_no: 2, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 10, amount: 10, machine_id: machineId },
  });
  expect(await queued(order.id)).toBe(2);
  expect(await listed(order.id)).toBe(true);
  return { order, store };
}

describe("the operator's screen", () => {
  it("drops every line when the CSM marks the order installed", async () => {
    const { order, store } = await givenOrder();
    const res = await as(csm).put(`/api/orders/${order.id}/stores/install`).send({ store_ids: [store.id] });
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ installed: 1, status: "Installed" });
    expect(await queued(order.id)).toBe(0);
    expect(await listed(order.id)).toBe(false);
  });

  it("drops every line when the order is closed", async () => {
    const { order } = await givenOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed" } });
    expect(await queued(order.id)).toBe(0);
    expect(await listed(order.id)).toBe(false);
  });
});
