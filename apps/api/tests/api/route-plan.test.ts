import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Route Plan (D19): one date, one team, several orders in visit order. Each stop is an ordinary
 * job; the first holds the team's calendar and the later ones share the day.
 */

/** Dates far ahead, one per test, so plans here never overlap jobs from other test files. */
let dayNo = 0;
const nextDay = () => {
  dayNo += 1;
  return new Date(Date.UTC(2035, 5, dayNo)).toISOString().slice(0, 10);
};

let om: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let paster: Awaited<ReturnType<typeof makeUser>>;
let driver: Awaited<ReturnType<typeof makeUser>>;
let area: { id: number; name: string };
let day: string;

beforeAll(async () => {
  om = await makeUser("OPERATION_MANAGER");
  csm = await makeUser("CSM");
  area = await prisma.area.create({ data: { name: uniq("Route area "), locality: "LOCAL" } });
});

beforeEach(async () => {
  paster = await makeUser("PASTER");
  driver = await makeUser("DRIVER");
  day = nextDay();
});

/** An order raised by the CSM whose one store sits at `location`, printed unless told otherwise. */
async function orderAt(location: string, produced = true) {
  const { order } = await makeOrder(csm, { produced });
  await prisma.orderStore.updateMany({ where: { order_id: order.id }, data: { location } });
  return order;
}

const plan = (stops: Record<string, unknown>[], over: Record<string, unknown> = {}) =>
  as(om)
    .post("/api/work-jobs/route-plan")
    .send({ date: day, member_ids: [paster.id, driver.id], stops, ...over });

/** One stop per order, each in the test area. */
const stopsFor = (orders: { id: number }[]) => orders.map((o) => ({ order_id: o.id, area_name: area.name }));

describe("making a route plan", () => {
  it("saves one job per stop in visit order, and only the first stop holds the team's day", async () => {
    const orders = [await orderAt(area.name), await orderAt(area.name), await orderAt(area.name)];
    const res = await plan(stopsFor(orders));
    expect(res.status).toBe(201);
    const jobs = res.body.jobs as { id: number; route_plan_id: number; route_seq: number; allow_double_booking: boolean; order: { id: number }; area: { name: string }; locality: string; csm: { id: number } }[];
    expect(jobs).toHaveLength(3);
    expect(jobs.map((j) => j.route_seq)).toEqual([1, 2, 3]);
    expect(jobs.map((j) => j.order.id)).toEqual(orders.map((o) => o.id));
    expect(new Set(jobs.map((j) => j.route_plan_id))).toEqual(new Set([res.body.route_plan_id]));
    // Each stop takes Base City / Out of Base City from its area and the CSM from the order's creator.
    for (const j of jobs) {
      expect(j.area.name).toBe(area.name);
      expect(j.locality).toBe("LOCAL");
      expect(j.csm.id).toBe(csm.id);
    }
    expect(jobs.map((j) => j.allow_double_booking)).toEqual([false, true, true]);

    const members = await prisma.workJobMember.findMany({ where: { job_id: { in: jobs.map((j) => j.id) } } });
    expect(members).toHaveLength(6);
    for (const m of members) expect(m.blocks_calendar).toBe(m.job_id === jobs[0]!.id);

    const saved = await prisma.workJob.findMany({ where: { route_plan_id: res.body.route_plan_id }, orderBy: { route_seq: "asc" } });
    expect(saved.map((j) => j.id)).toEqual(jobs.map((j) => j.id));
  });

  it("makes another job for the same team that day clash with the plan", async () => {
    const res = await plan(stopsFor([await orderAt(area.name), await orderAt(area.name)]));
    expect(res.status).toBe(201);
    const clash = await as(om)
      .post("/api/work-jobs")
      .send({ start_date: day, csm_user_id: csm.id, member_ids: [paster.id], locality: "LOCAL", area_name: area.name });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/already has work/);
  });

  it("says which stop a problem is on, and saves nothing", async () => {
    const first = await orderAt(area.name);
    const second = await orderAt(area.name);
    const res = await plan([
      { order_id: first.id, area_name: area.name },
      { order_id: second.id, area_name: uniq("Nowhere ") },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/^Stop 2: /);
    expect(res.body.message).toMatch(/Master Library/);
    expect(await prisma.workJob.count({ where: { order_id: { in: [first.id, second.id] } } })).toBe(0);
  });

  it("refuses a plan with fewer than two stops", async () => {
    const res = await plan(stopsFor([await orderAt(area.name)]));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/at least two/);
  });

  it("refuses a plan with no team", async () => {
    const res = await plan(stopsFor([await orderAt(area.name), await orderAt(area.name)]), { member_ids: [] });
    expect(res.status).toBe(400);
  });

  it("keeps the grid tag given on a stop (Assign Work's trip, 2026-12-20)", async () => {
    const [a, b] = [await orderAt(area.name), await orderAt(area.name)];
    const res = await plan([{ order_id: a.id, area_name: area.name, extra_tag: "cn" }, { order_id: b.id, area_name: area.name }]);
    expect(res.status).toBe(201);
    const jobs = res.body.jobs as { extra_tag: string | null; label: string }[];
    expect(jobs[0].extra_tag).toBe("CN");
    expect(jobs[0].label).toMatch(/CN$/);
    expect(jobs[1].extra_tag).toBeNull();
  });
});

describe("cancelling a stop", () => {
  it("passes the team's calendar hold from stop 1 to stop 2", async () => {
    const orders = [await orderAt(area.name), await orderAt(area.name), await orderAt(area.name)];
    const res = await plan(stopsFor(orders));
    expect(res.status).toBe(201);
    const [one, two, three] = res.body.jobs as { id: number }[];

    const cancel = await as(om).put(`/api/work-jobs/${one!.id}/status`).send({ status: "CANCELLED", reason: "Client called off" });
    expect(cancel.status).toBe(200);

    const next = await prisma.workJob.findUniqueOrThrow({ where: { id: two!.id }, include: { members: true } });
    expect(next.allow_double_booking).toBe(false);
    expect(next.members.every((m) => m.blocks_calendar)).toBe(true);
    const last = await prisma.workJob.findUniqueOrThrow({ where: { id: three!.id }, include: { members: true } });
    expect(last.allow_double_booking).toBe(true);
    expect(last.members.some((m) => m.blocks_calendar)).toBe(false);
    const gone = await prisma.workJobMember.findMany({ where: { job_id: one!.id } });
    expect(gone.some((m) => m.blocks_calendar)).toBe(false);

    // The day is still held, so another job for the team still clashes.
    const clash = await as(om)
      .post("/api/work-jobs")
      .send({ start_date: day, csm_user_id: csm.id, member_ids: [driver.id], locality: "LOCAL", area_name: area.name });
    expect(clash.status).toBe(409);
  });
});

describe("nearby open orders", () => {
  it("lists orders in the same area before the same district, and leaves out the first order", async () => {
    const district = uniq("District ");
    const home = await prisma.area.create({ data: { name: uniq("Home "), locality: "NON_LOCAL", district } });
    const near = await prisma.area.create({ data: { name: uniq("Near "), locality: "NON_LOCAL", district } });
    const far = await prisma.area.create({ data: { name: uniq("Far "), locality: "NON_LOCAL", district: uniq("Other district ") } });

    const first = await orderAt(home.name);
    // Created before the same-area order, so a list in creation order would put it first.
    const sameDistrict = await orderAt(near.name);
    const sameArea = await orderAt(home.name.toLowerCase());
    const elsewhere = await orderAt(far.name);
    // Still printing: listed, marked not ready, since a team may go before printing ends (2026-12-20).
    const printing = await orderAt(home.name, false);

    const res = await as(om).get(`/api/work-jobs/route-suggestions?order_id=${first.id}`);
    expect(res.status).toBe(200);
    expect(res.body.area).toBe(home.name);
    expect(res.body.district).toBe(district);
    const found = res.body.orders as { id: number; match: string; ready: boolean; stores: { location: string }[] }[];
    const ids = found.map((o) => o.id);
    expect(ids).not.toContain(first.id);
    expect(ids).not.toContain(elsewhere.id);
    expect(ids).toContain(printing.id);
    expect(ids).toContain(sameArea.id);
    expect(ids).toContain(sameDistrict.id);
    expect(ids.indexOf(sameArea.id)).toBeLessThan(ids.indexOf(sameDistrict.id));
    const byId = new Map(found.map((o) => [o.id, o]));
    expect(byId.get(sameArea.id)).toMatchObject({ match: "area", ready: true });
    expect(byId.get(sameDistrict.id)).toMatchObject({ match: "district", ready: true });
    expect(byId.get(printing.id)).toMatchObject({ match: "area", ready: false });
    expect(byId.get(sameArea.id)!.stores).toHaveLength(1);

    // Orders already on the plan are left out too.
    const without = await as(om).get(`/api/work-jobs/route-suggestions?order_id=${first.id}&exclude=${sameArea.id}`);
    expect(without.status).toBe(200);
    expect((without.body.orders as { id: number }[]).map((o) => o.id)).not.toContain(sameArea.id);
  });

  it("suggests nothing when the first order's stores are at no listed area", async () => {
    const first = await orderAt(uniq("Unlisted "));
    const res = await as(om).get(`/api/work-jobs/route-suggestions?order_id=${first.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ area: null, district: null, orders: [] });
  });
});
