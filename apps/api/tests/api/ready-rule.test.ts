import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * A field team is booked only once printing is done (owner, 2026-12-12): every store the job
 * covers must be "Ready for install" as the Production Tracker shows it.
 */

let dayNo = 0;
// Days in May 2034, apart from every other test file's dates.
const nextDay = () => new Date(Date.UTC(2034, 4, ++dayNo)).toISOString().slice(0, 10);

let pm: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let paster: Awaited<ReturnType<typeof makeUser>>;
let area: { name: string };

beforeAll(async () => {
  paster = await makeUser("PASTER");
  pm = await makeUser("OPERATION_MANAGER");
  csm = await makeUser("CSM");
  area = await prisma.area.create({ data: { name: uniq("Ready area "), locality: "LOCAL" } });
});

const book = (over: Record<string, unknown>) =>
  as(pm)
    .post("/api/work-jobs")
    .send({ start_date: nextDay(), csm_user_id: csm.id, member_ids: [], locality: "LOCAL", area_name: area.name, ...over });

/** A second store on the order, printed or not. */
async function addStore(orderId: number, produced: boolean) {
  const store = await prisma.orderStore.create({
    data: { order_id: orderId, s_no: 2, store_name: uniq("Second "), location: "Hyderabad" },
  });
  await prisma.orderItem.create({
    data: {
      order_id: orderId,
      order_store_id: store.id,
      s_no: 2,
      media: "Flex",
      width_inches: 12,
      height_inches: 12,
      qty: 1,
      total_sft: 1,
      rate: 10,
      amount: 10,
      production_completed: produced,
      assignments: { create: { user_id: csm.id, completed: produced } },
    },
  });
  return store;
}

describe("booking a team before printing is done (allowed from 2026-12-20)", () => {
  it("books an order whose printing has not started", async () => {
    const { order } = await makeOrder(csm);
    expect((await book({ order_id: order.id })).status).toBe(201);
  });

  it("books an order still in production", async () => {
    const { order } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: csm.id } });
    expect((await book({ order_id: order.id })).status).toBe(201);
  });

  it("books a printed order", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    expect((await book({ order_id: order.id })).status).toBe(201);
  });

  it("books any store of a part-printed order", async () => {
    const { order, store } = await makeOrder(csm, { produced: true });
    const waiting = await addStore(order.id, false);
    expect((await book({ order_id: order.id, store_ids: [waiting.id] })).status).toBe(201);
    expect((await book({ order_id: order.id, store_ids: [store.id] })).status).toBe(201);
  });

  it("books every stop of a route plan, printed or not", async () => {
    const { order: ready } = await makeOrder(csm, { produced: true });
    const { order: printing } = await makeOrder(csm);
    const res = await as(pm)
      .post("/api/work-jobs/route-plan")
      .send({
        date: nextDay(),
        member_ids: [paster.id],
        stops: [
          { order_id: ready.id, area_name: area.name, locality: "LOCAL" },
          { order_id: printing.id, area_name: area.name, locality: "LOCAL" },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("lets a CSM link their job to an order still printing", async () => {
    const { body: job } = await book({});
    const { order: printing } = await makeOrder(csm);
    expect((await as(csm).patch(`/api/csm-jobs/${job.id}`).send({ order_id: printing.id })).status).toBe(200);
  });

  it("still installs nothing that is printing: the store waits for its lines", async () => {
    const { order } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: csm.id } });
    const res = await as(pm).put(`/api/orders/${order.id}/items/${item.id}/install`);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/still being printed/);
  });
});

describe("GET /api/work-jobs/order-options: printed stores", () => {
  it("marks which stores a team can go to, and whether the whole order can go", async () => {
    const { order, store } = await makeOrder(csm, { produced: true });
    const waiting = await addStore(order.id, false);
    const res = await as(pm).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    expect(res.status).toBe(200);
    const row = res.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(row.ready).toBe(false);
    const byId = new Map(row.stores.map((s: { id: number }) => [s.id, s]));
    expect(byId.get(store.id)).toMatchObject({ ready: true, installed: false });
    expect(byId.get(waiting.id)).toMatchObject({ ready: false, installed: false });
  });
});
