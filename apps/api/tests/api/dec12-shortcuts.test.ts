import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-12, part A: the order picker says where each order is (A3), and the
 * Production Tracker counts each order's open field jobs for its Assign team shortcut (A1).
 */

let csm: Awaited<ReturnType<typeof makeUser>>;
let pm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  csm = await makeUser("CSM");
  // The Production Manager's role key is still OPERATION_MANAGER.
  pm = await makeUser("OPERATION_MANAGER");
});

describe("GET /api/work-jobs/order-options: area (A3)", () => {
  it("gives the listed area a store location names, case and spaces ignored", async () => {
    const name = uniq("Kothrud ");
    await prisma.area.create({ data: { name, locality: "NON_LOCAL", district: "Pune" } });
    const { order, store } = await makeOrder(csm);
    await prisma.orderStore.update({ where: { id: store.id }, data: { location: `  ${name.toUpperCase()} ` } });

    const res = await as(pm).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = res.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(row.area).toEqual({ name, locality: "NON_LOCAL", district: "Pune" });
  });

  it("gives null when no active area matches", async () => {
    const name = uniq("Closed area ");
    await prisma.area.create({ data: { name, locality: "LOCAL", is_active: false } });
    const { order, store } = await makeOrder(csm);
    await prisma.orderStore.update({ where: { id: store.id }, data: { location: name } });

    const res = await as(pm).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    const row = res.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(row.area).toBeNull();
  });
});

describe("GET /api/production-tracker: open_jobs (A1)", () => {
  it("counts assigned, started and on-hold jobs, not completed or cancelled ones", async () => {
    const { order } = await makeOrder(csm);
    const day = new Date();
    for (const status of ["ASSIGNED", "HOLD", "COMPLETED", "CANCELLED"] as const) {
      await prisma.workJob.create({ data: { order_id: order.id, start_date: day, end_date: day, status } });
    }
    const res = await as(pm).get("/api/production-tracker");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = res.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(row.open_jobs).toBe(2);

    const { order: fresh } = await makeOrder(csm);
    const again = await as(pm).get("/api/production-tracker");
    expect(again.body.orders.find((o: { id: number }) => o.id === fresh.id).open_jobs).toBe(0);
  });
});
