import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { currentFyStartYear } from "../../src/utils/fy";

/**
 * Change list 2026-12-12, part B: the financial year picked in the top bar travels as X-FY and
 * narrows the lists. Orders go by the year code in their number; open ones from earlier years
 * carry into the current FY.
 */

const cur = currentFyStartYear();
const yy = (y: number) => String(y).slice(-2);
const LAST = String(cur - 1);
const NOW_FY = String(cur);

let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let pm: Awaited<ReturnType<typeof makeUser>>;
/** Last FY's orders: one closed, one still open. This FY's: one. */
let oldClosed: number, oldOpen: number, thisYear: number;

/** An order numbered in year `y`, with a number nothing else in the run uses. */
async function orderIn(y: number, status: "Active" | "Completed") {
  const { order } = await makeOrder(csm);
  const n = String(Math.floor(Math.random() * 9000) + 1000);
  await prisma.order.update({
    where: { id: order.id },
    data: { order_no: `ORD${yy(y)}${n}`, status },
  });
  return order.id;
}

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  pm = await makeUser("OPERATION_MANAGER");
  oldClosed = await orderIn(cur - 1, "Completed");
  oldOpen = await orderIn(cur - 1, "Active");
  thisYear = await orderIn(cur, "Active");
});

const idsOf = (body: { data?: { id: number }[]; orders?: { id: number }[] }) =>
  new Set((body.data ?? body.orders ?? []).map((o) => o.id));

describe("GET /api/orders with X-FY", () => {
  it("shows an earlier FY's own orders only", async () => {
    const res = await as(admin).get("/api/orders?limit=500").set("X-FY", LAST);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ids = idsOf(res.body);
    expect(ids.has(oldClosed)).toBe(true);
    expect(ids.has(oldOpen)).toBe(true);
    expect(ids.has(thisYear)).toBe(false);
  });

  it("carries last year's open orders into the current FY, not its closed ones", async () => {
    const ids = idsOf((await as(admin).get("/api/orders?limit=500").set("X-FY", NOW_FY)).body);
    expect(ids.has(thisYear)).toBe(true);
    expect(ids.has(oldOpen)).toBe(true);
    expect(ids.has(oldClosed)).toBe(false);
  });

  it("narrows nothing without X-FY, or with a year outside the list", async () => {
    for (const fy of [undefined, "1999", "nonsense"]) {
      const req = as(admin).get("/api/orders?limit=500");
      const ids = idsOf((await (fy ? req.set("X-FY", fy) : req)).body);
      expect(ids.has(oldClosed) && ids.has(oldOpen) && ids.has(thisYear)).toBe(true);
    }
  });

  it("goes by order date for a number outside the ORD pattern", async () => {
    const { order } = await makeOrder(csm);
    // makeOrder numbers start with "T"; date it into last FY.
    await prisma.order.update({
      where: { id: order.id },
      data: { date: new Date(`${cur - 1}-06-15T06:00:00Z`), status: "Completed" },
    });
    expect(
      idsOf((await as(admin).get("/api/orders?limit=500").set("X-FY", LAST)).body).has(order.id),
    ).toBe(true);
    expect(
      idsOf((await as(admin).get("/api/orders?limit=500").set("X-FY", NOW_FY)).body).has(order.id),
    ).toBe(false);
  });
});

describe("dashboards and the tracker with X-FY", () => {
  it("counts the FY's orders on the CSM dashboard", async () => {
    const last = await as(csm).get("/api/dashboard").set("X-FY", LAST);
    const all = await as(csm).get("/api/dashboard");
    expect(last.status).toBe(200);
    expect(last.body.total_orders).toBeLessThan(all.body.total_orders);
  });

  it("keeps an earlier FY's still-active order on that year's tracker", async () => {
    const last = idsOf((await as(pm).get("/api/production-tracker").set("X-FY", LAST)).body);
    expect(last.has(oldOpen)).toBe(true);
    expect(last.has(thisYear)).toBe(false);
  });
});

describe("payment requests with X-FY", () => {
  it("lists those raised in the FY, and open ones in the current FY", async () => {
    const make = async (created: Date, status: "CANCELLED" | "ADMIN_REVIEW") =>
      (
        await prisma.paymentRequest.create({
          data: {
            order_id: oldOpen,
            requested_by: csm.id,
            amount: 100,
            upi_id: "test@okaxis",
            purpose: "Travel",
            bill_details_required: false,
            route: "ADMIN_THEN_CCM",
            status,
            created_at: created,
            idempotency_key: uniq("fy-"),
          },
        })
      ).id;
    const lastYear = new Date(`${cur - 1}-07-01T06:00:00Z`);
    const doneLastYear = await make(lastYear, "CANCELLED");
    const openLastYear = await make(lastYear, "ADMIN_REVIEW");

    const ids = async (fy: string) =>
      new Set(
        (
          (await as(admin).get("/api/payment-requests").set("X-FY", fy)).body.requests as {
            id: number;
          }[]
        ).map((r) => r.id),
      );
    const last = await ids(LAST);
    expect(last.has(doneLastYear) && last.has(openLastYear)).toBe(true);
    const now = await ids(NOW_FY);
    expect(now.has(openLastYear)).toBe(true);
    expect(now.has(doneLastYear)).toBe(false);
  });
});
