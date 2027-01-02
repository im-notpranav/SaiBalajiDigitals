import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma } from "./helpers";
import { addMonthlyJobs, DAY_MS, dayWindow, istDay, monthlyDue, monthlyNext } from "../../src/services/day-sheet";

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, pm: U, exec: U, accounts: U, csm: U, csm2: U, head: U, operator: U;

beforeAll(async () => {
  [admin, pm, exec, accounts, csm, csm2, head, operator] = await Promise.all(
    (["ADMIN", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "ACCOUNTS", "CSM", "CSM", "OPERATIONS_HEAD", "PRODUCTION"] as const).map((r) => makeUser(r)),
  );
});

const today = istDay(new Date());
const ago = (n: number) => new Date(dayWindow(today).start.getTime() - n * DAY_MS + DAY_MS / 2);
const aged = async (days: number, opts: Parameters<typeof makeOrder>[1] = {}) => {
  const made = await makeOrder(csm, opts);
  const order = await prisma.order.update({ where: { id: (made as any).order?.id ?? (made as any).id }, data: { date: ago(days) }, include: { items: true, stores: true } });
  return order;
};
const listed = async (id: number) => (await as(pm).get("/api/overdue-tasks").expect(200)).body.orders.find((o: any) => o.id === id);

describe("overdue tasks", () => {
  it("lists open orders more than 15 days old with their stage and no money", async () => {
    const [on, over] = [await aged(15), await aged(16)];
    expect(await listed(on.id)).toBeUndefined();
    const row = await listed(over.id);
    expect(row).toMatchObject({ days: 16, stage: "unassigned", lines_total: 1, lines_to_make: 1 });
    expect(row.lines_no_machine).toHaveLength(1);
    expect(JSON.stringify(row)).not.toMatch(/amount|value|rate|cost|1000/);
    const { count } = (await as(pm).get("/api/overdue-tasks/count").expect(200)).body;
    expect(count).toBe((await as(pm).get("/api/overdue-tasks")).body.orders.length);
  });

  it("is the Production Manager's and the Admin's only", async () => {
    await as(admin).get("/api/overdue-tasks").expect(200);
    for (const u of [csm, exec, accounts, operator]) await as(u).get("/api/overdue-tasks").expect(403);
    const o = await aged(20);
    await as(head).post(`/api/overdue-tasks/${o.id}/remind`).send({}).expect(403);
  });

  it("lets the Production Manager move an order through production and installation", async () => {
    const o = await aged(20);
    const machine = await prisma.machine.create({ data: { name: `M${o.order_no}` } });
    await as(pm).patch(`/api/orders/${o.id}/items/machine`).send({ item_ids: [o.items[0]!.id], machine_ids: [machine.id] }).expect(200);
    expect((await listed(o.id)).stage).toBe("production");
    await as(pm).get("/api/users/production-staff").expect(200);
    await as(pm).post("/api/orders/production/complete").send({ orders: [{ order_id: o.id }], confirmation_reason: "Seen made", unassigned_worker_id: operator.id }).expect(200);
    const row = await listed(o.id);
    expect(row).toMatchObject({ stage: "installation", lines_to_make: 0 });
    expect(row.stores_open).toHaveLength(1);
    await as(pm).put(`/api/orders/${o.id}/stores/install`).send({ store_ids: [o.stores[0]!.id] }).expect(200);
    expect((await listed(o.id)).stage).toBe("billing");
    // Other edits of an order stay closed to them.
    await as(pm).put(`/api/orders/${o.id}`).send({}).expect(403);
  });

  it("reminds whoever the order waits on, and notes it on the order", async () => {
    const o = await aged(20, { installed: true });
    const res = await as(pm).post(`/api/overdue-tasks/${o.id}/remind`).send({ message: "Bill it today" }).expect(200);
    expect(res.body.told).toEqual(["Accounts", csm.name]);
    for (const u of [accounts, csm]) {
      const n = await prisma.notification.findFirst({ where: { user_id: u.id, title: `Overdue: ${o.order_no}` } });
      expect(n?.body).toContain("Bill it today");
    }
    expect(await prisma.orderNote.count({ where: { order_id: o.id, author_id: pm.id } })).toBe(1);
    const fresh = await aged(3);
    await as(pm).post(`/api/overdue-tasks/${fresh.id}/remind`).send({}).expect(404);
  });
});

describe("monthly work", () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  it("falls on the same day each month, or a short month's last day", () => {
    const job = { starts_on: d("2027-01-31"), last_day: null };
    expect(monthlyDue(job, "2027-01-30")).toBeNull();
    expect(monthlyDue(job, "2027-01-31")).toBe("2027-01-31");
    expect(monthlyDue({ ...job, last_day: d("2027-01-31") }, "2027-02-27")).toBeNull();
    expect(monthlyDue({ ...job, last_day: d("2027-01-31") }, "2027-02-28")).toBe("2027-02-28");
    expect(monthlyDue({ ...job, last_day: d("2027-02-28") }, "2027-04-02")).toBe("2027-03-31");
    expect(monthlyNext({ ...job, last_day: d("2027-01-31") }, "2027-01-31")).toBe("2027-02-28");
    expect(monthlyNext({ ...job, last_day: d("2027-12-31") }, "2027-12-31")).toBe("2028-01-31");
  });

  it("goes on the sheet once a month, with its reminder, and never comes back after removal", async () => {
    const body = { note: "Send the stock report", starts_on: today, time: "00:00" };
    const { monthly } = (await as(csm2).post("/api/day-sheets/monthly").send(body).expect(201)).body;
    const sheet = (await as(csm2).get("/api/day-sheets").expect(200)).body;
    const entry = sheet.entries.find((e: any) => e.monthly_id === monthly.id);
    expect(entry.note).toBe(body.note);
    expect(entry.remind_at).toBeNull(); // its time had passed when it was written
    expect(sheet.monthly[0].next_day > today).toBe(true);
    await as(csm2).delete(`/api/day-sheets/${entry.id}`).expect(200);
    await addMonthlyJobs();
    expect((await as(csm2).get("/api/day-sheets").expect(200)).body.entries.some((e: any) => e.monthly_id === monthly.id)).toBe(false);

    // The next month's: added on its day, waiting for its reminder, once however often it runs.
    const next = new Date(`${sheet.monthly[0].next_day}T00:00:00+05:30`);
    await Promise.all([addMonthlyJobs(next), addMonthlyJobs(next)]);
    const rows = await prisma.daySheetEntry.findMany({ where: { monthly_id: monthly.id, id: { not: entry.id } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.remind_at).not.toBeNull();
    expect(rows[0]!.reminded_at).toBeNull();

    // Stopping it leaves what is on the sheet.
    await as(csm2).delete(`/api/day-sheets/monthly/${monthly.id}`).expect(200);
    expect(await prisma.daySheetEntry.count({ where: { id: rows[0]!.id, monthly_id: null } })).toBe(1);
  });

  it("is each person's own, and starts today or later", async () => {
    const past = istDay(new Date(Date.now() - 2 * DAY_MS));
    await as(csm2).post("/api/day-sheets/monthly").send({ note: "x", starts_on: past, time: "09:00" }).expect(400);
    const { monthly } = (await as(csm2).post("/api/day-sheets/monthly").send({ note: "Mine", starts_on: istDay(new Date(Date.now() + 3 * DAY_MS)), time: "09:00" }).expect(201)).body;
    await as(csm).patch(`/api/day-sheets/monthly/${monthly.id}`).send({ note: "Theirs" }).expect(404);
    await as(csm).delete(`/api/day-sheets/monthly/${monthly.id}`).expect(404);
    const res = await as(csm2).patch(`/api/day-sheets/monthly/${monthly.id}`).send({ time: "18:30" }).expect(200);
    expect(res.body.monthly).toMatchObject({ note: "Mine", time: "18:30" });
  });
});

describe("CSM orders", () => {
  it("shows the Operations Head every CSM's orders with their amounts", async () => {
    const o = await aged(1);
    const row = (await as(head).get("/api/dashboard/csm-orders").expect(200)).body.orders.find((r: any) => r.id === o.id);
    expect(row).toMatchObject({ csm: csm.name, amount: 1000, billed: 0, received: 0, due: 1000, stage: "unassigned" });
    for (const u of [pm, csm, exec]) await as(u).get("/api/dashboard/csm-orders").expect(403);
  });
});
