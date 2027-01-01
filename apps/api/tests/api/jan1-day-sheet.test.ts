import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { addMonthlyJobs, DAY_MS, dayWindow, istDay, monthlyDue, monthlyNext, repeatText, sendDaySheetReminders } from "../../src/services/day-sheet";

/** Day sheets: repeating jobs, marks, the quiet 60 days of a payment, and the Admin's jobs (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, om: U, head: U, csm: U, accounts: U, paster: U;

beforeAll(async () => {
  [admin, om, head, csm, accounts, paster] = await Promise.all((["ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD", "CSM", "ACCOUNTS", "PASTER"] as const).map((r) => makeUser(r)));
});

const today = istDay(new Date());
const shift = (day: string, n: number) => istDay(new Date(dayWindow(day).start.getTime() + n * DAY_MS + DAY_MS / 2));
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const sheet = async (u: U, query = "") => (await as(u).get(`/api/day-sheets${query}`).expect(200)).body;
const mark = (u: U, body: object) => as(u).put("/api/day-sheets/mark").send(body);
const give = (body: object, u = admin) => as(u).post("/api/day-sheets/given").send({ note: "Given", day: today, ...body });
const batchOf = async (batch: string, u = admin) => (await as(u).get("/api/day-sheets/given").expect(200)).body.batches.find((b: any) => b.batch === batch);
const noon = (day: string) => new Date(`${day}T12:00:00+05:30`);

describe("when a job repeats", () => {
  // 2027-01-04 is a Monday.
  const from = (over: object) => ({ starts_on: d("2027-01-04"), last_day: null, ...over });

  it("daily: working days only, and a missed day is not added later", () => {
    const job = from({ repeat: "DAILY" as const });
    const off = new Set(["2027-01-14"]);
    expect(monthlyDue(job, "2027-01-04", off)).toBe("2027-01-04");
    expect(monthlyDue(job, "2027-01-10", off)).toBeNull(); // Sunday
    expect(monthlyDue(job, "2027-01-14", off)).toBeNull(); // holiday
    // Three days missed: only today's.
    expect(monthlyDue({ ...job, last_day: d("2027-01-05") }, "2027-01-08", off)).toBe("2027-01-08");
    expect(monthlyNext({ ...job, last_day: d("2027-01-09") }, "2027-01-09", off)).toBe("2027-01-11");
    expect(monthlyNext({ ...job, last_day: d("2027-01-13") }, "2027-01-13", off)).toBe("2027-01-15");
  });

  it("weekly, monthly and custom: on the day itself, even a holiday or Sunday", () => {
    const off = new Set(["2027-01-13", "2027-01-26"]);
    const weekly = from({ repeat: "WEEKLY" as const, weekdays: [0, 3] });
    expect(monthlyDue(weekly, "2027-01-05")).toBeNull();
    expect(monthlyNext(weekly, "2027-01-04", off)).toBe("2027-01-06");
    expect(monthlyDue({ ...weekly, last_day: d("2027-01-06") }, "2027-01-10", off)).toBe("2027-01-10");
    expect(monthlyDue({ ...weekly, last_day: d("2027-01-10") }, "2027-01-13", off)).toBe("2027-01-13");
    // Missed a fortnight: the latest one alone.
    expect(monthlyDue({ ...weekly, last_day: d("2027-01-06") }, "2027-01-19", off)).toBe("2027-01-17");
    const custom = from({ repeat: "CUSTOM" as const, every_days: 10 });
    expect(monthlyDue({ ...custom, last_day: d("2027-01-04") }, "2027-01-13")).toBeNull();
    expect(monthlyDue({ ...custom, last_day: d("2027-01-04") }, "2027-01-14")).toBe("2027-01-14");
    expect(monthlyNext({ ...custom, last_day: d("2027-01-14") }, "2027-01-15")).toBe("2027-01-24");
    expect(monthlyNext(from({ starts_on: d("2026-12-26"), last_day: d("2026-12-26") }), "2027-01-02", off)).toBe("2027-01-26");
  });

  it("says it in words", () => {
    expect(repeatText(from({ repeat: "DAILY" as const }))).toBe("Every working day");
    expect(repeatText(from({ repeat: "WEEKLY" as const, weekdays: [1, 3, 5] }))).toBe("Every Monday, Wednesday and Friday");
    expect(repeatText(from({ repeat: "CUSTOM" as const, every_days: 3 }))).toBe("Every 3 days");
    expect(repeatText(from({}))).toBe("Every month on the 4th");
  });
});

describe("one's own repeating job", () => {
  const add = (body: object, u = csm) => as(u).post("/api/day-sheets/monthly").send({ note: uniq("Job "), starts_on: today, time: "00:00", ...body });

  it("needs what its kind needs", async () => {
    await add({ repeat: "WEEKLY" }).expect(400);
    await add({ repeat: "WEEKLY", weekdays: [7] }).expect(400);
    await add({ repeat: "CUSTOM" }).expect(400);
    await add({ repeat: "CUSTOM", every_days: 1 }).expect(400);
    await add({ repeat: "CUSTOM", every_days: 366 }).expect(400);
    // Nothing said is monthly, as before; what the kind does not use is not kept.
    expect((await add({ weekdays: [1], every_days: 5 }).expect(201)).body.monthly).toMatchObject({ repeat: "MONTHLY", weekdays: [], every_days: null });
  });

  it("is added once a day however often it is read, and an unfinished daily one stays on its own day", async () => {
    const { monthly } = (await add({ repeat: "DAILY", starts_on: shift(today, 1) }).expect(201)).body;
    const copies = () => prisma.daySheetEntry.findMany({ where: { monthly_id: monthly.id }, orderBy: { day: "asc" } });
    expect(await copies()).toHaveLength(0);
    let first = shift(today, 1);
    while (weekday(first) === 0) first = shift(first, 1);
    await Promise.all([addMonthlyJobs(noon(first)), addMonthlyJobs(noon(first)), addMonthlyJobs(noon(first))]);
    let second = shift(first, 1);
    while (weekday(second) === 0) second = shift(second, 1);
    await addMonthlyJobs(noon(second));
    expect((await copies()).map((c) => c.day.toISOString().slice(0, 10))).toEqual([first, second]);
    const on = async (day: string) => (await sheet(csm, `?day=${day}`)).entries.filter((e: any) => e.monthly_id === monthly.id).map((e: any) => e.day.slice(0, 10));
    expect(await on(second)).toEqual([second]);
    expect(await on(first)).toEqual([first]);
    // Stopped, the missed one does not come back either.
    await as(csm).delete(`/api/day-sheets/monthly/${monthly.id}`).expect(200);
    expect((await sheet(csm, `?day=${second}`)).entries.some((e: any) => e.note === monthly.note && e.day.slice(0, 10) === first)).toBe(false);
  });

  it("leaves a daily job out on a public holiday", async () => {
    let day = shift(today, 20);
    while (weekday(day) === 0) day = shift(day, 1);
    const { monthly } = (await add({ repeat: "DAILY", starts_on: day }).expect(201)).body;
    const holiday = await prisma.publicHoliday.upsert({ where: { day: d(day) }, create: { day: d(day), name: "Test holiday" }, update: {} });
    await addMonthlyJobs(noon(day));
    expect(await prisma.daySheetEntry.count({ where: { monthly_id: monthly.id } })).toBe(0);
    await prisma.publicHoliday.delete({ where: { id: holiday.id } });
  });

  it("can be changed to another kind", async () => {
    const { monthly } = (await add({ repeat: "CUSTOM", every_days: 3 }).expect(201)).body;
    await as(csm).patch(`/api/day-sheets/monthly/${monthly.id}`).send({ repeat: "WEEKLY" }).expect(400);
    const res = await as(csm).patch(`/api/day-sheets/monthly/${monthly.id}`).send({ repeat: "WEEKLY", weekdays: [5, 1, 1] }).expect(200);
    expect(res.body.monthly).toMatchObject({ repeat: "WEEKLY", weekdays: [1, 5], every_days: null });
    const listed = (await sheet(csm)).monthly.find((m: any) => m.id === monthly.id);
    expect(listed.repeat_text).toBe("Every Monday and Friday");
  });

  it("changed to another kind, is not added for a day gone by", async () => {
    const { monthly } = (await add({ repeat: "CUSTOM", every_days: 300 }).expect(201)).body;
    const old = { starts_on: d(shift(today, -40)), last_day: d(shift(today, -40)) };
    await prisma.daySheetEntry.deleteMany({ where: { monthly_id: monthly.id } });
    await prisma.monthlyJob.update({ where: { id: monthly.id }, data: old });
    const copies = async () => (await prisma.daySheetEntry.findMany({ where: { monthly_id: monthly.id } })).map((c) => c.day.toISOString().slice(0, 10));
    const edit = (body: object) => as(csm).patch(`/api/day-sheets/monthly/${monthly.id}`).send(body).expect(200);
    await edit({ repeat: "WEEKLY", weekdays: [weekday(shift(today, -1)), weekday(shift(today, -2))] });
    expect(await copies()).toEqual([]);
    await edit({ weekdays: [weekday(shift(today, -3))] });
    expect(await copies()).toEqual([]);
    // Today counts.
    await edit({ weekdays: [weekday(today)] });
    expect(await copies()).toEqual([today]);
  });

  it("is deleted for one day, or for that day and all later ones", async () => {
    const { monthly } = (await add({ repeat: "CUSTOM", every_days: 2 }).expect(201)).body;
    await addMonthlyJobs(noon(shift(today, 2)));
    await addMonthlyJobs(noon(shift(today, 4)));
    const ids = (await prisma.daySheetEntry.findMany({ where: { monthly_id: monthly.id }, orderBy: { day: "asc" } })).map((e) => e.id);
    expect(ids).toHaveLength(3);
    await as(accounts).delete(`/api/day-sheets/${ids[1]}?later=1`).expect(404);
    await as(csm).delete(`/api/day-sheets/${ids[0]}`).expect(200);
    expect(await prisma.monthlyJob.count({ where: { id: monthly.id } })).toBe(1);
    await as(csm).delete(`/api/day-sheets/${ids[1]}?later=1`).expect(200);
    expect(await prisma.monthlyJob.count({ where: { id: monthly.id } })).toBe(0);
    expect(await prisma.daySheetEntry.count({ where: { id: { in: ids } } })).toBe(0);
  });
});

describe("completing and deleting a row the system lists", () => {
  const rowOf = (s: any, id: number) => s.rows.find((r: any) => r.kind === "order" && r.ref_id === id);

  it("changes only that person's own sheet", async () => {
    const { order } = await makeOrder(csm);
    const before = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    const key = { kind: "order", ref_id: order.id };
    expect(rowOf(await sheet(csm), order.id)).toMatchObject({ done_at: null, marked: false, next: "Get it started in production" });

    await mark(csm, { ...key, done: true }).expect(200);
    expect(rowOf(await sheet(csm), order.id)).toMatchObject({ marked: true });
    expect(rowOf(await sheet(csm), order.id).done_at).toBeTruthy();
    // Gone from the next day on.
    expect(rowOf(await sheet(csm, `?day=${shift(today, 1)}`), order.id)).toBeUndefined();
    await mark(csm, { ...key, done: false }).expect(200);
    expect(rowOf(await sheet(csm), order.id).done_at).toBeNull();
    expect(await prisma.daySheetRemark.count({ where: { user_id: csm.id, ...key } })).toBe(0);

    await mark(csm, { ...key, hidden: true }).expect(200);
    const s = await sheet(csm);
    expect(rowOf(s, order.id)).toBeUndefined();
    expect(s.deleted.rows.map((r: any) => r.ref_id)).toContain(order.id);
    await mark(csm, { ...key, hidden: false }).expect(200);
    expect(rowOf(await sheet(csm), order.id)).toBeTruthy();

    // Another person's mark is their own, and the order never changed.
    await mark(admin, { ...key, done: true }).expect(200);
    expect(rowOf(await sheet(csm), order.id).done_at).toBeNull();
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toEqual(before);
  });

  it("keeps the mark when the remark is cleared, and the remark when the mark is", async () => {
    const { order } = await makeOrder(csm);
    const key = { kind: "order", ref_id: order.id };
    const remark = (text: string) => as(csm).put("/api/day-sheets/remark").send({ ...key, remark: text }).expect(200);
    await remark("Called");
    await mark(csm, { ...key, done: true }).expect(200);
    await remark("");
    expect(rowOf(await sheet(csm), order.id)).toMatchObject({ marked: true, remark: null });
    await remark("Called again");
    await mark(csm, { ...key, done: false }).expect(200);
    expect(rowOf(await sheet(csm), order.id)).toMatchObject({ marked: false, remark: "Called again" });
    await remark("");
    expect(await prisma.daySheetRemark.count({ where: { user_id: csm.id, ...key } })).toBe(0);
  });

  it("lapses when the order comes to a new stage", async () => {
    const { order, store } = await makeOrder(csm);
    for (const body of [{ done: true }, { hidden: true }]) await mark(csm, { kind: "order", ref_id: order.id, ...body }).expect(200);
    expect(rowOf(await sheet(csm), order.id)).toBeUndefined();
    const at = new Date(Date.now() + 1000);
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { installed_at: at } });
    await prisma.orderStore.update({ where: { id: store!.id }, data: { installed_at: at } });
    await prisma.order.update({ where: { id: order.id }, data: { status: "Installed" } });
    expect(rowOf(await sheet(csm), order.id)).toMatchObject({ status: "Awaiting billing", done_at: null, next: "Get it billed" });
  });

  it("lapses when another line is given to production, and not when an operator takes the same one", async () => {
    const pe = await makeUser("PRODUCTION_MANAGER");
    const { order, store } = await makeOrder(csm);
    const ago = (days: number) => new Date(Date.now() - days * DAY_MS);
    const machine = await prisma.machine.create({ data: { name: uniq("M ") } });
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItem.update({ where: { id: item.id }, data: { machine_id: machine.id, machine_assigned_at: ago(2) } });
    const on = async (u: U, kind: string) => (await sheet(u)).rows.find((r: any) => r.kind === kind && r.ref_id === order.id);
    for (const [u, kind] of [[pe, "production"], [csm, "order"]] as const) await mark(u, { kind, ref_id: order.id, hidden: true }).expect(200);
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: pe.id, assigned_at: new Date(Date.now() + 1000) } });
    expect([await on(pe, "production"), await on(csm, "order")]).toEqual([undefined, undefined]);
    await prisma.orderItem.create({
      data: {
        order_id: order.id, order_store_id: store!.id, s_no: 2, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 10, amount: 10,
        machine_id: machine.id, machine_assigned_at: new Date(Date.now() + 1000),
      },
    });
    expect(await on(pe, "production")).toMatchObject({ status: "In production", marked: false });
    expect(await on(csm, "order")).toMatchObject({ status: "In production", marked: false });
  });

  it("lapses when the team stops a field job", async () => {
    const job = await prisma.workJob.create({
      data: { start_date: d(shift(today, -1)), end_date: d(today), members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: d(shift(today, -1)), end_date: d(today) } } },
    });
    const on = async (u: U) => (await sheet(u)).rows.find((r: any) => r.kind === "job" && r.ref_id === job.id);
    for (const u of [om, paster]) await mark(u, { kind: "job", ref_id: job.id, hidden: true }).expect(200);
    expect([await on(om), await on(paster)]).toEqual([undefined, undefined]);
    await prisma.workJob.update({ where: { id: job.id }, data: { status: "HOLD", field_flag: "HOLD", field_flag_reason: "Shop shut", field_flag_at: new Date(Date.now() + 1000), field_flag_by: paster.id } });
    expect(await on(om)).toMatchObject({ status: "On hold", next: "Find out when it can go on" });
    expect(await on(paster)).toMatchObject({ status: "On hold" });
  });

  it("refuses a mark that says nothing, both or a wrong kind, and the Operations Head", async () => {
    await mark(csm, { kind: "order", ref_id: 1 }).expect(400);
    await mark(csm, { kind: "order", ref_id: 1, done: true, hidden: true }).expect(400);
    await mark(csm, { kind: "repeat", ref_id: 1, hidden: false }).expect(400);
    await mark(head, { kind: "order", ref_id: 1, done: true }).expect(403);
  });
});

describe("an order that waits for its payment alone", () => {
  const billed = async (days: number | null, over: { part?: boolean; short?: boolean; installed?: boolean } = {}) => {
    const { order, store } = await makeOrder(csm, { installed: over.installed ?? true });
    const at = new Date(Date.now() - (days ?? 0) * DAY_MS);
    await prisma.order.update({ where: { id: order.id }, data: { created_at: new Date(Date.now() - 100 * DAY_MS), status: over.part || over.short ? "Pending" : "BillingCompleted" } });
    if (days === null) await prisma.orderStore.update({ where: { id: store!.id }, data: { installed_at: new Date(Date.now() - 61 * DAY_MS) } });
    await prisma.invoice.create({
      data: {
        order_id: order.id, invoice_no: uniq("INV-"), bill_amount: over.short ? 400 : 1000, billing_date: days === null ? null : at, billing_completed_at: at,
        created_at: days === null ? new Date(Date.now() - 61 * DAY_MS) : at, amount_received: over.part ? 300 : null,
      },
    });
    return order.id;
  };
  const row = async (id: number, query = "") => (await sheet(csm, query)).rows.find((r: any) => r.ref_id === id);

  it("is off the sheet until over 60 days from the bill, and then shows the days", async () => {
    const [fresh, sixty, over, part] = [await billed(0), await billed(60), await billed(61), await billed(75, { part: true })];
    expect(await row(fresh)).toBeUndefined();
    expect(await row(sixty)).toBeUndefined();
    expect(await row(over)).toMatchObject({ status: "Awaiting payment", payment_days: 61, next: "Ask the client for the payment", done_at: null });
    expect(await row(part)).toMatchObject({ status: "Awaiting payment", payment_days: 75 });
    // The days before the bill still show the order.
    expect(await row(sixty, `?day=${shift(today, -61)}`)).toMatchObject({ status: "Billed" });
  });

  it("counts from the latest bill still standing, and from completion without a date", async () => {
    const id = await billed(90);
    await prisma.invoice.create({ data: { order_id: id, invoice_no: uniq("INV-"), bill_amount: 0.01, billing_date: new Date(Date.now() - 10 * DAY_MS) } });
    expect(await row(id)).toBeUndefined();
    await prisma.invoice.updateMany({ where: { order_id: id, bill_amount: 0.01 }, data: { credit_amount: 0.01 } });
    expect(await row(id)).toMatchObject({ payment_days: 90 });
    expect(await row(await billed(null))).toMatchObject({ payment_days: 61 });
  });

  it("stays on the sheet while something else is left", async () => {
    expect(await row(await billed(5, { short: true }))).toMatchObject({ status: "Pending (billing / payment)" });
    expect(await row(await billed(5, { installed: false }))).toMatchObject({ status: "Awaiting installation", next: "Get it installed" });
  });
});

describe("an order billed in full", () => {
  const bill = async (owner: U, days: number) => {
    const { order, store } = await makeOrder(owner, { installed: true });
    const at = new Date(Date.now() - days * DAY_MS);
    await prisma.order.update({ where: { id: order.id }, data: { created_at: new Date(Date.now() - 100 * DAY_MS), status: "BillingCompleted" } });
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV-"), bill_amount: 1000, billing_date: at, billing_completed_at: at, created_at: at } });
    return { id: order.id, store: store!.id };
  };
  const row = async (u: U, id: number) => (await sheet(u)).rows.find((r: any) => r.ref_id === id);

  it("stays on the sheet while warranty work or an urgent reprint is to be fitted", async () => {
    for (const [redo, seen] of [
      [{ redo_kind: "WARRANTY", redo_state: "APPROVED" }, { status: "Warranty work open", next: "Get the warranty work done" }],
      [{ redo_kind: "URGENT_REPRINT", redo_state: "PENDING" }, { status: "Reprint open", next: "Get the reprint made and fitted" }],
    ] as const) {
      const o = await bill(csm, 5);
      expect(await row(csm, o.id)).toBeUndefined();
      const line = await prisma.orderItem.create({
        data: { order_id: o.id, order_store_id: o.store, s_no: 2, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 10, amount: 10, redo_at: new Date(), ...redo },
      });
      const listed = await row(csm, o.id);
      expect(listed).toMatchObject({ ...seen, done_at: null });
      expect(listed.payment_days).toBeUndefined();
      await prisma.orderItem.update({ where: { id: line.id }, data: { installed_at: new Date() } });
      expect(await row(csm, o.id)).toBeUndefined();
    }
  });

  it("is not cut off by newer orders once it is unpaid for long", async () => {
    const busy = await makeUser("CSM");
    const { id } = await bill(busy, 90);
    await prisma.order.createMany({ data: Array.from({ length: 501 }, () => ({ order_no: uniq("T"), client_name: "Test client", creator_name: busy.name, created_by: busy.id, status: "Active" as const })) });
    expect(await row(busy, id)).toMatchObject({ status: "Awaiting payment", payment_days: 90 });
    await prisma.order.deleteMany({ where: { created_by: busy.id, status: "Active" } });
  });
});

describe("jobs the Admin gives", () => {
  it("keep the Admin's remarks, with each person's own beside their name", async () => {
    const [a, b] = [await makeUser("HELPER"), await makeUser("HELPER")];
    const { batch } = (await give({ user_ids: [a.id, b.id], remarks: "Take the long ladder" }).expect(201)).body;
    const { id } = await prisma.daySheetEntry.findFirstOrThrow({ where: { batch, user_id: a.id } });
    const say = (u: U, remark: string) => as(u).put("/api/day-sheets/remark").send({ kind: "given", ref_id: id, remark });
    await as(a).patch(`/api/day-sheets/${id}`).send({ remarks: "Mine" }).expect(403);
    await say(b, "Not mine").expect(404);
    await say(a, "Shop was shut").expect(200);
    expect((await sheet(a)).entries[0]).toMatchObject({ remarks: "Take the long ladder", my_remark: "Shop was shut", hidden: false });
    const notes = async () => {
      const listed = await batchOf(batch);
      expect(listed.remarks).toBe("Take the long ladder");
      return Object.fromEntries(listed.people.map((p: any) => [p.id, [p.state, p.note]]));
    };
    expect(await notes()).toEqual({ [a.id]: ["pending", "Shop was shut"], [b.id]: ["pending", null] });

    // Deleting keeps the remark, a remark keeps the deletion, and putting it back keeps the remark.
    await as(a).delete(`/api/day-sheets/${id}`).expect(200);
    expect((await notes())[a.id]).toEqual(["deleted", "Shop was shut"]);
    await say(a, "").expect(200);
    expect((await sheet(a)).entries).toHaveLength(0);
    await say(a, "Shut for good").expect(200);
    expect((await notes())[a.id]).toEqual(["deleted", "Shut for good"]);
    await mark(a, { kind: "given", ref_id: id, hidden: false }).expect(200);
    expect((await sheet(a)).entries[0]).toMatchObject({ my_remark: "Shut for good" });
    // One's own job has one remark, as before.
    const own = (await as(a).post("/api/day-sheets").send({ note: "Own" }).expect(201)).body.entry;
    await as(a).patch(`/api/day-sheets/${own.id}`).send({ remarks: "Mine" }).expect(200);
    await as(a).put("/api/day-sheets/remark").send({ kind: "given", ref_id: own.id, remark: "x" }).expect(404);
  });

  it("list a job of one day however many repeat, and a repeat everybody stopped only while it is recent", async () => {
    const who = await makeUser("HELPER");
    const key = uniq("many-");
    const at = (days: number) => new Date(Date.now() - days * DAY_MS);
    const copies = (name: string, n: number, days: number) => Array.from({ length: n }, (_, i) => ({ user_id: who.id, day: d(shift(today, -days)), note: name, batch: `${key}${name}${i}`, given_by: admin.id, created_at: at(days) }));
    // Stopped by the person, with one copy done long ago and a later one not.
    const gone = await prisma.monthlyJob.create({ data: { user_id: who.id, note: "gone", batch: `${key}gone0`, starts_on: d(shift(today, -9)), repeat: "DAILY", given_by: admin.id } });
    await prisma.daySheetEntry.createMany({ data: [...copies("gone", 1, 9).map((c) => ({ ...c, completed_at: at(9) })), ...copies("gone", 1, 8)] });
    await as(who).delete(`/api/day-sheets/monthly/${gone.id}`).expect(200);
    const names = async () => (await as(admin).get("/api/day-sheets/given").expect(200)).body.batches.map((b: any) => b.batch).filter((b: string) => b.startsWith(key));
    expect(await names()).toEqual([`${key}gone0`]);
    expect((await batchOf(`${key}gone0`)).people).toMatchObject([{ state: "deleted", copies: 2, done: 1 }]);

    // Running repeats are beside the 50, not among them.
    await prisma.monthlyJob.createMany({ data: Array.from({ length: 51 }, (_, i) => ({ user_id: who.id, note: "run", batch: `${key}run${i}`, starts_on: d(today), repeat: "DAILY" as const, given_by: admin.id })) });
    await prisma.daySheetEntry.createMany({ data: [...copies("run", 51, 0), ...copies("once", 1, 7)] });
    expect(await names()).toEqual(expect.arrayContaining([`${key}once0`, `${key}run0`, `${key}run50`, `${key}gone0`]));
    await prisma.daySheetEntry.createMany({ data: copies("new", 50, 0) });
    const after = await names();
    expect(after).toContain(`${key}run50`);
    expect(after).not.toContain(`${key}gone0`);
    await prisma.daySheetEntry.deleteMany({ where: { batch: { startsWith: key } } });
    await prisma.monthlyJob.deleteMany({ where: { batch: { startsWith: key } } });
  });

  it("go to the people and roles picked, once each, with one notification", async () => {
    const [d1, d2, gone] = [await makeUser("DRIVER"), await makeUser("DRIVER"), await makeUser("DRIVER", { is_active: false })];
    const note = uniq("Service the vehicle ");
    const { batch, people } = (await give({ note, user_ids: [d1.id, csm.id], roles: ["DRIVER"], client_name: "Big C" }).expect(201)).body;
    const copies = await prisma.daySheetEntry.findMany({ where: { batch } });
    expect(copies).toHaveLength(people);
    const ids = copies.map((c) => c.user_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([d1.id, d2.id, csm.id]));
    expect(ids).not.toContain(gone.id);
    expect(copies.every((c) => c.given_by === admin.id)).toBe(true);
    expect(await prisma.notification.count({ where: { user_id: d1.id, body: note, link: "daysheet" } })).toBe(1);
    expect((await sheet(d1)).entries.find((e: any) => e.batch === batch)).toMatchObject({ note, given_by_name: admin.name });
    // Whoever joins the role later does not get it.
    const late = await makeUser("DRIVER");
    expect((await sheet(late)).entries).toHaveLength(0);
  });

  it("are the Admin's to give, see and withdraw", async () => {
    for (const u of [om, head, csm]) expect((await give({ user_ids: [paster.id] }, u)).status).toBe(403);
    for (const u of [om, csm]) await as(u).get("/api/day-sheets/given").expect(403);
    await as(head).get("/api/day-sheets/given").expect(200);
    const { batch } = (await give({ user_ids: [paster.id] }).expect(201)).body;
    for (const u of [om, head, paster]) await as(u).delete(`/api/day-sheets/given/${batch}`).expect(403);
    await give({}).expect(400);
    await give({ user_ids: [paster.id], day: shift(today, -1) }).expect(400);
    await give({ user_ids: [paster.id], repeat: "WEEKLY" }).expect(400);
    await give({ user_ids: [head.id] }).expect(400);
    await give({ user_ids: [(await makeUser("DRIVER", { is_active: false })).id] }).expect(400);
  });

  it("are completed or deleted by the person, changed in nothing else, and counted either way", async () => {
    const [a, b, c] = [await makeUser("HELPER"), await makeUser("HELPER"), await makeUser("HELPER")];
    const remind_at = new Date(Date.now() + 3_600_000);
    const { batch } = (await give({ user_ids: [a.id, b.id, c.id], remind_at: remind_at.toISOString() }).expect(201)).body;
    const copy = (u: U) => prisma.daySheetEntry.findFirstOrThrow({ where: { batch, user_id: u.id } });
    await as(a).patch(`/api/day-sheets/${(await copy(a)).id}`).send({ note: "Something else" }).expect(403);
    await as(a).patch(`/api/day-sheets/${(await copy(a)).id}`).send({ completed: true }).expect(200);
    await as(a).delete(`/api/day-sheets/${(await copy(b)).id}`).expect(404);
    await as(b).delete(`/api/day-sheets/${(await copy(b)).id}`).expect(200);
    const s = await sheet(b);
    expect(s.entries).toHaveLength(0);
    expect(s.deleted.entries).toHaveLength(1);

    const states = async () => Object.fromEntries((await batchOf(batch)).people.map((p: any) => [p.id, p.state]));
    expect(await states()).toEqual({ [a.id]: "done", [b.id]: "deleted", [c.id]: "pending" });
    await sendDaySheetReminders(new Date(remind_at.getTime() + 1000));
    const reminded = (u: U) => prisma.notification.count({ where: { user_id: u.id, title: "Day sheet reminder" } });
    expect([await reminded(a), await reminded(b), await reminded(c)]).toEqual([0, 0, 1]);

    await mark(b, { kind: "given", ref_id: (await copy(b)).id, hidden: false }).expect(200);
    expect((await sheet(b)).entries).toHaveLength(1);
    expect((await states())[b.id]).toBe("pending");

    // Withdrawn: the finished copy stays.
    await as(admin).delete(`/api/day-sheets/given/${batch}`).expect(200);
    expect(await states()).toEqual({ [a.id]: "done" });
    await as(admin).delete(`/api/day-sheets/given/${batch}`).expect(404);
  });

  it("repeat on everyone's sheet, until the person stops theirs or the Admin withdraws it", async () => {
    const [a, b] = [await makeUser("HELPER"), await makeUser("HELPER")];
    const note = uniq("Check the stock ");
    const { batch } = (await give({ note, user_ids: [a.id, b.id], repeat: "CUSTOM", every_days: 2, time: "00:00" }).expect(201)).body;
    const count = (u: U) => prisma.daySheetEntry.count({ where: { batch, user_id: u.id } });
    expect([await count(a), await count(b)]).toEqual([1, 1]);
    const mine = (await sheet(a)).monthly.find((m: any) => m.batch === batch);
    expect(mine).toMatchObject({ repeat_text: "Every 2 days", given_by_name: admin.name });
    await as(a).patch(`/api/day-sheets/monthly/${mine.id}`).send({ note: "Less" }).expect(403);
    const first = await prisma.daySheetEntry.findFirstOrThrow({ where: { batch, user_id: a.id } });
    await as(a).delete(`/api/day-sheets/${first.id}?later=1`).expect(200);
    expect((await sheet(a)).monthly.some((m: any) => m.batch === batch)).toBe(false);

    await addMonthlyJobs(noon(shift(today, 2)));
    expect([await count(a), await count(b)]).toEqual([1, 2]);
    const listed = await batchOf(batch);
    expect(listed).toMatchObject({ repeat: "Every 2 days", day: today });
    expect(Object.fromEntries(listed.people.map((p: any) => [p.id, [p.state, p.copies]]))).toEqual({ [a.id]: ["deleted", 1], [b.id]: ["pending", 2] });
    // One notification for the job, not one a day.
    expect(await prisma.notification.count({ where: { user_id: b.id, title: { startsWith: "New job" } } })).toBe(1);

    await as(admin).delete(`/api/day-sheets/given/${batch}`).expect(200);
    await addMonthlyJobs(noon(shift(today, 4)));
    expect([await count(a), await count(b)]).toEqual([0, 0]);
  });

  it("stay in the branch the Admin works in", async () => {
    const vja = (await prisma.branch.findFirstOrThrow({ where: { code: "VJA" } })).id;
    const there = await prisma.user.update({ where: { id: (await makeUser("HELPER")).id }, data: { branch_id: vja } });
    const here = await makeUser("HELPER");
    const inVja = (r: any) => r.set("X-Branch", String(vja));
    const { batch } = (await inVja(as(admin).post("/api/day-sheets/given")).send({ note: "Branch job", day: today, roles: ["HELPER"] }).expect(201)).body;
    const got = (await prisma.daySheetEntry.findMany({ where: { batch } })).map((e) => e.user_id);
    expect(got).toContain(there.id);
    expect(got).not.toContain(here.id);
    await inVja(as(admin).post("/api/day-sheets/given")).send({ note: "x", day: today, user_ids: [here.id] }).expect(400);

    // Given in all branches, and withdrawn in one: the others keep theirs.
    const both = (await give({ user_ids: [there.id, here.id] }).expect(201)).body.batch;
    const seen = (await inVja(as(admin).get("/api/day-sheets/given")).expect(200)).body.batches.find((b: any) => b.batch === both);
    expect(seen.people.map((p: any) => p.id)).toEqual([there.id]);
    await inVja(as(admin).delete(`/api/day-sheets/given/${both}`)).expect(200);
    expect((await prisma.daySheetEntry.findMany({ where: { batch: both } })).map((e) => e.user_id)).toEqual([here.id]);
    const people = (await inVja(as(admin).get("/api/day-sheets/people")).expect(200)).body.people;
    expect(people.find((p: any) => p.id === there.id).can_be_given).toBe(true);
    expect(people.some((p: any) => p.id === accounts.id && p.can_be_given)).toBe(false);
  });
});
