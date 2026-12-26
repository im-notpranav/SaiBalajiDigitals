import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Role review phase 5 (2026-12-11): the Admin's "Waiting on you" strip (D4), the Production
 * Tracker (D2), and the Production Manager seeing no money (D2).
 */

let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let pm: Awaited<ReturnType<typeof makeUser>>;
let accounts: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  // The Production Manager's role key is still OPERATION_MANAGER.
  pm = await makeUser("OPERATION_MANAGER");
  accounts = await makeUser("ACCOUNTS");
});

describe("GET /api/dashboard/admin-waiting (D4)", () => {
  const waiting = async () => {
    const res = await as(admin).get("/api/dashboard/admin-waiting");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return Object.fromEntries(res.body.waiting.map((w: { key: string; count: number }) => [w.key, w.count])) as Record<string, number>;
  };

  it("is the Admin's alone", async () => {
    for (const who of [csm, pm, accounts]) {
      expect((await as(who).get("/api/dashboard/admin-waiting")).status).toBe(403);
    }
  });

  it("counts a pending rate card, a requested lump-sum order and a payment request in Admin review", async () => {
    const before = await waiting();

    const client = await prisma.client.create({ data: { name: uniq("Waiting client ") } });
    const media = await prisma.media.create({ data: { name: uniq("Waiting media ") } });
    await prisma.rateCard.create({
      data: { client_id: client.id, media_id: media.id, rate: 12, effective_from: new Date(), status: "PENDING", created_by: csm.id },
    });
    await prisma.lumpSumRequest.create({
      data: {
        client_name: client.name,
        csm_user_id: csm.id,
        requested_by: csm.id,
        store_name: "Site office",
        location: "Hyderabad",
        description: "Signage already installed",
        amount: 5000,
      },
    });
    const { order } = await makeOrder(csm);
    await prisma.paymentRequest.create({
      data: {
        order_id: order.id,
        requested_by: csm.id,
        amount: 400,
        upi_id: "test@okaxis",
        purpose: "Travel",
        bill_details_required: false,
        route: "ADMIN_THEN_CCM",
        status: "ADMIN_REVIEW",
        idempotency_key: uniq("idem-"),
      },
    });

    const after = await waiting();
    expect(after.rate_cards).toBe(before.rate_cards! + 1);
    expect(after.lump_sums).toBe(before.lump_sums! + 1);
    expect(after.payments).toBe(before.payments! + 1);
    // Nothing else moved.
    expect(after.change_requests).toBe(before.change_requests);
    expect(after.close_short).toBe(before.close_short);
  });

  it("counts a client's waiting rates as one card, and new names and unconfirmed locations (2026-12-20)", async () => {
    const before = await waiting();
    const client = await prisma.client.create({ data: { name: uniq("Card client ") } });
    for (const n of ["A", "B", "C"]) {
      const media = await prisma.media.create({ data: { name: uniq(`Card media ${n} `) } });
      await prisma.rateCard.create({
        data: { client_id: client.id, media_id: media.id, rate: 10, effective_from: new Date(), status: "PENDING", created_by: csm.id },
      });
    }
    await prisma.masterNameRequest.create({ data: { kind: "LOCATION", name: uniq("Asked place "), requested_by: csm.id } });
    const areas = await Promise.all(
      ["X", "Y"].map((n) => prisma.area.create({ data: { name: uniq(`Unconfirmed ${n} `), locality: "LOCAL", needs_confirmation: true } })),
    );

    const after = await waiting();
    expect(after.rate_cards).toBe(before.rate_cards! + 1);
    expect(after.names).toBe(before.names! + 1);
    expect(after.locations).toBe(before.locations! + 2);

    // The admin confirms both locations at once, as Out of Base City, with a district and state (both needed since 2026-12-22).
    const ids = areas.map((a) => a.id);
    const half = await as(admin).post("/api/master-library/locations/confirm").send({ ids, locality: "NON_LOCAL", district: "Warangal" });
    expect(half.status).toBe(400);
    expect((await waiting()).locations).toBe(after.locations);
    const res = await as(admin).post("/api/master-library/locations/confirm").send({ ids, locality: "NON_LOCAL", district: "Warangal", state: "Telangana" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.confirmed).toBe(2);
    const done = await prisma.area.findMany({ where: { id: { in: ids } } });
    expect(done.every((a) => !a.needs_confirmation && a.locality === "NON_LOCAL" && a.district === "Warangal")).toBe(true);
    expect((await waiting()).locations).toBe(before.locations);
    // Only the admin confirms.
    expect((await as(csm).post("/api/master-library/locations/confirm").send({ ids: [ids[0]], locality: "LOCAL" })).status).toBe(403);
  });

  it("returns the month's money", async () => {
    const res = await as(admin).get("/api/dashboard/admin-waiting");
    expect(Object.keys(res.body.money).sort()).toEqual(
      ["billed_month", "collected_month", "overdue_clients", "overdue_count", "overdue_total"].sort(),
    );
  });
});

describe("GET /api/production-tracker (D2)", () => {
  /** An order whose one item has one operator, finished or not. */
  async function withOperator(done: boolean) {
    const made = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: made.order.id } });
    const worker = await makeUser("PRODUCTION");
    await prisma.orderItemAssignment.create({
      data: { order_item_id: item.id, user_id: worker.id, completed: done, completed_at: done ? new Date() : null },
    });
    if (done) {
      await prisma.orderItem.update({ where: { id: item.id }, data: { production_completed: true, production_completed_at: new Date() } });
    }
    return { ...made, worker };
  }

  it("puts each active order at its stage, and refuses a CSM", async () => {
    const waitingOrder = await makeOrder(csm);
    const inProduction = await withOperator(false);
    const ready = await withOperator(true);
    const awaiting = await withOperator(true);
    const day = new Date();
    await prisma.workJob.create({
      data: {
        order_id: awaiting.order.id,
        start_date: day,
        end_date: day,
        status: "COMPLETED",
        completed_at: new Date(),
        stores: { create: [{ order_store_id: awaiting.store.id }] },
      },
    });

    const res = await as(pm).get("/api/production-tracker");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const stageOf = (id: number) => res.body.orders.find((o: { id: number }) => o.id === id)?.stage;
    expect(stageOf(waitingOrder.order.id)).toBe("WAITING");
    expect(stageOf(inProduction.order.id)).toBe("IN_PRODUCTION");
    expect(stageOf(ready.order.id)).toBe("READY");
    expect(stageOf(awaiting.order.id)).toBe("AWAITING_CSM");

    const row = res.body.orders.find((o: { id: number }) => o.id === inProduction.order.id);
    expect(row.holder).toBe(inProduction.worker.name);
    // No money on the tracker.
    expect(row).not.toHaveProperty("total_amount");
    expect(res.body.counts.WAITING).toBeGreaterThanOrEqual(1);

    expect((await as(admin).get("/api/production-tracker")).status).toBe(200);
    expect((await as(csm).get("/api/production-tracker")).status).toBe(403);
  });

  it("leaves out an order once every store is installed", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const res = await as(pm).get("/api/production-tracker");
    expect(res.body.orders.some((o: { id: number }) => o.id === order.id)).toBe(false);
  });
});

describe("the Production Manager sees no money (D2)", () => {
  it("gets an order without rates, amounts, totals or billing", async () => {
    const { order } = await makeOrder(csm);
    const res = await as(pm).get(`/api/orders/${order.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const item of res.body.items) {
      expect(item).not.toHaveProperty("rate");
      expect(item).not.toHaveProperty("amount");
    }
    for (const store of res.body.stores) {
      for (const item of store.items ?? []) {
        expect(item).not.toHaveProperty("rate");
        expect(item).not.toHaveProperty("amount");
      }
    }
    expect(res.body).not.toHaveProperty("total_amount");
    expect(res.body).not.toHaveProperty("billing");

    // The Admin still sees them on the same order.
    const full = await as(admin).get(`/api/orders/${order.id}`);
    expect(full.body.items[0]).toHaveProperty("amount");
    expect(full.body).toHaveProperty("total_amount");
    expect(full.body).toHaveProperty("billing");
  });

  it("is refused rate cards and the Admin's dashboards", async () => {
    expect((await as(pm).get("/api/rate-cards")).status).toBe(403);
    expect((await as(pm).get("/api/dashboard/admin")).status).toBe(403);
    expect((await as(pm).get("/api/dashboard/csm")).status).toBe(403);
  });
});
