import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { storeStage } from "../../src/utils/tracker-stage";

/**
 * Direct install (owner, 2026-12-13): a store whose lines need no printing. It can take a field
 * team before production, its lines stay out of the printing queue, and its CSM, the
 * Production Manager (OPERATION_MANAGER) or an admin sets it.
 */

let dayNo = 0;
// Days in August 2036, apart from every other test file's dates.
const nextDay = () => new Date(Date.UTC(2036, 7, ++dayNo)).toISOString().slice(0, 10);

let pm: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let otherCsm: Awaited<ReturnType<typeof makeUser>>;
let executive: Awaited<ReturnType<typeof makeUser>>;
let operator: Awaited<ReturnType<typeof makeUser>>;
let area: { name: string };

beforeAll(async () => {
  pm = await makeUser("OPERATION_MANAGER");
  csm = await makeUser("CSM");
  otherCsm = await makeUser("CSM");
  executive = await makeUser("PRODUCTION_MANAGER");
  operator = await makeUser("PRODUCTION");
  area = await prisma.area.create({ data: { name: uniq("Direct area "), locality: "LOCAL" } });
});

const book = (over: Record<string, unknown>) =>
  as(pm)
    .post("/api/work-jobs")
    .send({ start_date: nextDay(), csm_user_id: csm.id, member_ids: [], locality: "LOCAL", area_name: area.name, ...over });

const mark = (who: Parameters<typeof as>[0], orderId: number, storeId: number, noPrinting: boolean) =>
  as(who).put(`/api/orders/${orderId}/stores/${storeId}/printing`).send({ no_printing: noPrinting });

describe("PUT /api/orders/:orderId/stores/:storeId/printing", () => {
  it("lets the order's CSM, the Production Manager and an admin set it, not another CSM", async () => {
    const { order, store } = await makeOrder(csm);
    expect((await mark(otherCsm, order.id, store.id, true)).status).toBe(403);
    expect((await mark(executive, order.id, store.id, true)).status).toBe(403);

    const res = await mark(csm, order.id, store.id, true);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.no_printing).toBe(true);
    expect((await mark(pm, order.id, store.id, false)).status).toBe(200);
    const admin = await makeUser("ADMIN");
    expect((await mark(admin, order.id, store.id, true)).status).toBe(200);

    const log = await prisma.orderChangeLog.findMany({ where: { order_id: order.id } });
    expect(log.map((l) => l.field_changed)).toContain("S01 Printing");
  });

  it("refuses a store whose lines are already with operators", async () => {
    const { order, store } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    expect((await mark(csm, order.id, store.id, true)).status).toBe(409);
  });

  it("refuses an installed store", async () => {
    const { order, store } = await makeOrder(csm, { installed: true });
    expect((await mark(csm, order.id, store.id, true)).status).toBe(400);
  });
});

describe("booking a team on a direct-install store", () => {
  it("order-options shows a direct-install store ready, and the team is booked", async () => {
    const { order, store } = await makeOrder(csm);
    await mark(csm, order.id, store.id, true);

    const options = await as(pm).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    const row = options.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(row.ready).toBe(true);
    expect(row.stores[0]).toMatchObject({ id: store.id, ready: true, no_printing: true });

    const res = await book({ order_id: order.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("shows the other stores of a mixed order as still printing, and books them all the same (2026-12-20)", async () => {
    const { order, store } = await makeOrder(csm);
    const printing = await prisma.orderStore.create({
      data: { order_id: order.id, s_no: 2, store_name: uniq("Printing "), location: "Hyderabad" },
    });
    await prisma.orderItem.create({
      data: {
        order_id: order.id,
        order_store_id: printing.id,
        s_no: 1,
        media: "Flex",
        width_inches: 12,
        height_inches: 12,
        qty: 1,
        total_sft: 1,
        rate: 10,
        amount: 10,
        assignments: { create: { user_id: operator.id } },
      },
    });
    await mark(csm, order.id, store.id, true);

    const options = await as(pm).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    const row = options.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(row.ready).toBe(false);
    expect(row.stores.find((s: { id: number }) => s.id === printing.id)).toMatchObject({ ready: false });
    expect((await book({ order_id: order.id, store_ids: [printing.id] })).status).toBe(201);
    expect((await book({ order_id: order.id, store_ids: [store.id] })).status).toBe(201);
  });
});

describe("the printing queue leaves direct-install lines out", () => {
  it("refuses giving its lines to an operator, one at a time or in bulk", async () => {
    const { order, store } = await makeOrder(csm);
    await mark(csm, order.id, store.id, true);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });

    const one = await as(executive).patch(`/api/orders/${order.id}/items/${item.id}/assign`).send({ assigned_to: [operator.id] });
    expect(one.status).toBe(400);
    expect(one.body.message).toContain("direct install");

    const bulk = await as(executive)
      .patch(`/api/orders/${order.id}/items/assign`)
      .send({ mode: "add", assignments: [{ item_id: item.id, user_ids: [operator.id] }] });
    expect(bulk.status).toBe(400);
    expect(await prisma.orderItemAssignment.count({ where: { order_item_id: item.id } })).toBe(0);
  });

  it("lets the CSM mark it installed with no production work", async () => {
    const { order, store } = await makeOrder(csm);
    await mark(csm, order.id, store.id, true);
    const res = await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe("storeStage for a direct-install store", () => {
  const day = new Date("2036-08-01T00:00:00Z");
  it("is ready for install with no lines given out, then out for install once a team is on", () => {
    expect(storeStage([], [], "CSM", day, true)).toMatchObject({ stage: "READY", since: day });
    const job = { status: "ASSIGNED" as const, start_date: day, started_at: null, completed_at: null, members: [{ user: { name: "P" } }] };
    expect(storeStage([], [job], "CSM", day, true).stage).toBe("OUT_FOR_INSTALL");
    expect(storeStage([], [], "CSM", day, false).stage).toBe("WAITING");
  });
});
