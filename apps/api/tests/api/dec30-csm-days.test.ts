import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { attendanceMonth } from "../../src/utils/attendance-month";
import { addDays, parseDay, todayIST } from "../../src/utils/work-allocation";
import { sendDaySheetReminders } from "../../src/services/day-sheet";
import { closeMissedLogouts } from "../../src/services/attendance";
import { addLeaveCalls } from "../../src/services/csm-leave";
import { notifyUser } from "../../src/services/notifications.service";

/** A CSM's login, visits, no-uniform days and leave with cover (owner, 2026-12-30). */
type U = Awaited<ReturnType<typeof makeUser>>;
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0"), Buffer.alloc(64)]);
const OFFICE = { lat: 17.385, lng: 78.4867, accuracy: 10 };
const FAR = { lat: 17.6, lng: 78.4867, accuracy: 10 };
const today = todayIST();
let boss: U, ravi: U, sita: U, third: U;
let home: number;

const stamp = (u: U, way: "in" | "out", place: object, visit?: number) => {
  const r = as(u).post(`/api/attendance/${way}`).set("Content-Type", "application/octet-stream").set("X-Place", JSON.stringify(place));
  return (visit ? r.set("X-Visit", String(visit)) : r).send(JPG);
};
const ask = (u: U, body: object) => as(u).post("/api/csm-requests/days").send(body);
const leaveOf = async (u: U, cover: U, from: string, to = from, more: object = {}) =>
  as(u).post("/api/csm-requests/leaves").send({ from, to, reason: "Family function", cover_id: cover.id, ...more });
const act = (u: U, id: number, what: string, body: object = {}) => as(u).post(`/api/csm-requests/leaves/${id}/${what}`).send(body);

beforeAll(async () => {
  [boss, ravi, sita, third] = [await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("CSM"), await makeUser("CSM")];
  home = (await prisma.branch.findFirstOrThrow({ where: { is_default: true } })).id;
  await prisma.branch.update({ where: { id: home }, data: { office_lat: OFFICE.lat, office_lng: OFFICE.lng, office_radius_m: 300 } });
});

describe("login and logout on every working day, when it is switched on", () => {
  beforeAll(() => void (process.env.CSM_DAILY_LOGIN = "1"));
  afterAll(() => void delete process.env.CSM_DAILY_LOGIN);

  it("marks the day present, and shows the Admin a login away from the office", async () => {
    const u = await makeUser("CSM");
    expect((await stamp(u, "in", OFFICE)).status).toBe(201);
    expect((await stamp(u, "in", OFFICE)).status).toBe(409);
    expect((await stamp(u, "out", OFFICE)).status).toBe(201);
    const own = async () => (await as(u).get("/api/attendance/mine")).body.days.find((d: any) => d.day === today);
    // In and out at once is not a day's work.
    expect(await own()).toMatchObject({ days: 0.5, cut: "SHORT", away: false });
    await prisma.attendance.updateMany({ where: { user_id: u.id }, data: { in_at: new Date(`${today}T09:30:00+05:30`), out_at: new Date(`${today}T18:30:00+05:30`), minutes: 540 } });
    expect(await own()).toMatchObject({ status: "PRESENT", days: 1, late: false });

    const far = await makeUser("CSM");
    await stamp(far, "in", FAR);
    const page = (await as(boss).get("/api/csm-requests/attendance")).body;
    expect(page.people.find((p: any) => p.user_id === far.id)).toMatchObject({ away: 1 });
    expect(page.no_office).not.toContain("Hyderabad");
    // On the report of the Admin and Cost Control, and of nobody else; the page of logins is the field staff's.
    const field = (await as(boss).get("/api/attendance")).body;
    expect(field.entries.some((e: any) => [u.id, far.id].includes(e.user_id))).toBe(false);
    expect(JSON.stringify((await as(boss).get("/api/attendance/report")).body)).toContain(far.name);
    expect(JSON.stringify((await as(await makeUser("OPERATION_MANAGER")).get("/api/attendance/report")).body)).not.toContain(far.name);
    expect((await as(sita).get("/api/csm-requests/attendance")).status).toBe(403);
  });

  it("counts a missed logout as half a day until the Admin approves the right time", async () => {
    const u = await makeUser("CSM");
    const cost = await makeUser("COST_CONTROL_MANAGER");
    const { body } = await stamp(u, "in", OFFICE);
    const before = addDays(today, -2);
    const early = new Date(`${before}T09:30:00+05:30`);
    await prisma.attendance.update({ where: { id: body.entry.id }, data: { in_at: early, day: parseDay(before) } });
    await closeMissedLogouts();
    const day = async () => (await as(boss).get(`/api/csm-requests/attendance?month=${attendanceMonth(before)}`)).body.people.find((p: any) => p.user_id === u.id);
    expect(await day()).toMatchObject({ half_days: 1, days: 0.5 });
    const manager = await makeUser("OPERATION_MANAGER");
    const fix = { kind: "TIMES", day: before, out_time: "18:30", reason: "Forgot", user_id: u.id };
    expect((await as(manager).post(`/api/attendance/${body.entry.id}/review`).send({ note: "Seen" })).status).toBe(403);
    expect((await as(manager).post("/api/attendance-requests").send(fix)).status).toBe(403);
    expect((await as(manager).get("/api/csm-requests/attendance")).status).toBe(403);
    expect((await as(manager).get(`/api/attendance/${body.entry.id}/photo/in`)).status).toBe(404);
    expect((await as(cost).get("/api/csm-requests/attendance")).status).toBe(200);
    expect((await as(cost).get(`/api/attendance/${body.entry.id}/photo/in`)).status).toBe(200);
    const asked = await as(cost).post("/api/attendance-requests").send(fix);
    expect((await as(cost).post(`/api/attendance-requests/${asked.body.request.id}/approve`).send({})).status).toBe(403);
    expect((await as(boss).post(`/api/attendance-requests/${asked.body.request.id}/approve`).send({})).status).toBe(200);
    expect(await day()).toMatchObject({ present: 1, days: 1 });
  });
});

describe("visits and no-uniform days", () => {
  it("refuses a login without a visit while the daily login is off, but lets an open one log out", async () => {
    const u = await makeUser("CSM");
    expect((await stamp(u, "in", OFFICE)).status).toBe(409);
    await prisma.user.update({ where: { id: u.id }, data: { created_at: new Date(Date.now() - 40 * 86_400_000) } });
    const last = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    const mine = (await as(u).get(`/api/attendance/mine?month=${last}`)).body;
    expect(mine).toMatchObject({ daily_login: false, totals: { no_login: 0 } });
    expect(mine.days.some((d: any) => d.status === "NO_LOGIN")).toBe(false);
    expect((await as(boss).get("/api/csm-requests/attendance")).body.daily_login).toBe(false);
    await prisma.attendance.create({ data: { user_id: u.id, kind: "DUTY", day: parseDay(today), in_at: new Date(Date.now() - 3_600_000), in_lat: OFFICE.lat, in_lng: OFFICE.lng } });
    expect((await stamp(u, "out", OFFICE)).status).toBe(201);
  });

  it("lets a CSM log in for a visit only once it is approved, away from the office and not marked", async () => {
    const u = await makeUser("CSM");
    const r = await ask(u, { kind: "VISIT", day: today, reason: "Measure the site", client_name: "Big C", area: "Kurnool" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.request.id;
    expect((await stamp(u, "in", FAR, id)).status).toBe(409);
    expect((await as(u).post(`/api/csm-requests/days/${id}/approve`).send({})).status).toBe(403);
    expect((await as(boss).post(`/api/csm-requests/days/${id}/approve`).send({})).status).toBe(200);
    expect((await as(u).get("/api/attendance/mine")).body.visits).toHaveLength(1);
    expect((await stamp(third, "in", FAR, id)).status).toBe(409);
    expect((await stamp(u, "in", FAR, id)).body.entry).toMatchObject({ visit_id: id, away: false });
    expect((await stamp(u, "out", FAR)).status).toBe(201);
    const d = (await as(u).get("/api/attendance/mine")).body.days.find((x: any) => x.day === today);
    expect(d).toMatchObject({ status: "PRESENT", away: false });
    expect(d.visits[0].done).toBe(true);
    expect((await stamp(u, "in", FAR, id)).status).toBe(409);
  });

  it("tells the Admin how many no-uniform days the CSM had that month", async () => {
    const u = await makeUser("CSM");
    const day = today;
    const first = (await ask(u, { kind: "NO_UNIFORM", day, reason: "In the wash" })).body.request;
    expect((await ask(u, { kind: "NO_UNIFORM", day, reason: "Again" })).status).toBe(409);
    expect((await ask(u, { kind: "NO_UNIFORM", day: addDays(today, -1), reason: "Late" })).status).toBe(400);
    await as(boss).post(`/api/csm-requests/days/${first.id}/approve`).send({});
    const old = await prisma.csmDayRequest.create({ data: { user_id: u.id, kind: "NO_UNIFORM", day: parseDay(`${today.slice(0, 7)}-${today.endsWith("-15") ? "16" : "15"}`), reason: "Torn" } });
    const waiting = (await as(boss).get("/api/csm-requests/days?view=waiting")).body.requests;
    expect(waiting.find((w: any) => w.id === old.id)).toMatchObject({ taken_this_month: 1 });
    expect((await as(boss).post(`/api/csm-requests/days/${old.id}/reject`).send({})).status).toBe(400);
  });

  it("can be decided by someone given the kind, never by the one who asked", async () => {
    const head = await makeUser("OPERATIONS_HEAD");
    const r = (await ask(ravi, { kind: "NO_UNIFORM", day: today, reason: "Lost button" })).body.request;
    expect((await as(head).post(`/api/approvals/csm_day/${r.id}/approve`).send({})).status).not.toBe(200);
    await prisma.approvalPermission.create({ data: { user_id: head.id, kind: "NO_UNIFORM", allowed: true } });
    const queue = (await as(head).get("/api/approvals/queue")).body.requests;
    expect(queue.find((q: any) => q.source === "csm_day" && q.id === r.id)).toMatchObject({ title: ravi.name });
    const done = await as(head).post(`/api/approvals/csm_day/${r.id}/approve`).send({});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });
});

describe("leave with cover", () => {
  it("starts only when the cover accepted and the Admin approved, and puts the calls on both day sheets", async () => {
    const day = addDays(today, 10);
    const r = await leaveOf(ravi, sita, day);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.leave.id;
    expect((await act(boss, id, "approve")).status).toBe(409);
    expect((await act(third, id, "accept")).status).toBe(404);
    expect((await act(sita, id, "refuse", { note: "I am away too" })).status).toBe(200);
    expect((await act(ravi, id, "cover", { cover_id: sita.id })).status).toBe(400);
    expect((await act(ravi, id, "cover", { cover_id: third.id })).status).toBe(200);
    expect((await act(third, id, "accept")).status).toBe(200);
    expect(await prisma.daySheetEntry.count({ where: { csm_leave_id: id } })).toBe(0);
    const ok = await act(boss, id, "approve");
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const calls = await prisma.daySheetEntry.findMany({ where: { csm_leave_id: id } });
    expect(new Set(calls.map((c) => c.user_id))).toEqual(new Set([ravi.id, third.id]));
    expect(calls.every((c) => c.time === "18:00")).toBe(true);
    // Same dates again, and a cover who is away, are refused.
    expect((await leaveOf(ravi, sita, day)).status).toBe(409);
    expect((await leaveOf(sita, ravi, day)).status).toBe(400);
    expect((await act(ravi, id, "cancel")).status).toBe(200);
    expect(await prisma.daySheetEntry.count({ where: { csm_leave_id: id } })).toBe(0);
  });

  it("lets the Admin approve an urgent one with a cover of their choice", async () => {
    const id = (await leaveOf(ravi, sita, addDays(today, 20), undefined, { urgent: true })).body.leave.id;
    const r = await act(boss, id, "approve", { cover_id: third.id });
    expect(r.status).toBe(200);
    expect(r.body.leave).toMatchObject({ status: "APPROVED", cover: { id: third.id }, accepted_at: null });
    await act(ravi, id, "cancel");
  });

  it("reminds at 5:30 pm and again at 6 pm", async () => {
    const [a, b] = [await makeUser("CSM"), await makeUser("CSM")];
    let day = addDays(today, 5);
    while (parseDay(day).getUTCDay() < 2) day = addDays(day, 1); // Not Sunday or Monday: the evening before is a working day.
    const l = await prisma.csmLeave.create({ data: { user_id: a.id, cover_id: b.id, from_date: parseDay(day), to_date: parseDay(day), reason: "x", status: "APPROVED" } });
    await prisma.$transaction((tx) => addLeaveCalls(tx, l, a, b, new Date()));
    const count = () => prisma.notification.count({ where: { user_id: a.id, title: "Day sheet reminder" } });
    const at = (d: string, t: string) => new Date(`${d}T${t}:00+05:30`);
    const eve = addDays(day, -1);
    const seen: number[] = [];
    for (const [d, t] of [[eve, "17:29"], [eve, "17:30"], [eve, "17:45"], [eve, "18:00"], [eve, "18:30"], [day, "17:30"], [day, "18:00"]] as const) {
      await sendDaySheetReminders(at(d, t));
      seen.push(await count());
    }
    expect(seen).toEqual([0, 1, 1, 2, 2, 3, 4]);
  });

  it("opens the clients and orders to the cover on the leave's days only, and the sale stays with the CSM on leave", async () => {
    const [away, cover, stranger] = [await makeUser("CSM"), await makeUser("CSM"), await makeUser("CSM")];
    const name = uniq("Cover client ");
    const client = await prisma.client.create({ data: { name, branchCsms: { create: { branch_id: home, csm_user_id: away.id } } } });
    const { order } = await makeOrder(away);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: name, client_id: client.id } });
    const sees = async (u: U) => JSON.stringify((await as(u).get(`/api/orders?order_no=${order.order_no}`)).body).includes(order.order_no);
    const writes = async (u: U) => (await as(u).put(`/api/day-sheets/orders/${order.id}/work`).send({ work_details: "Called" })).status;
    expect([await sees(cover), await writes(cover)]).toEqual([false, 403]);

    const l = await prisma.csmLeave.create({ data: { user_id: away.id, cover_id: cover.id, from_date: parseDay(addDays(today, 1)), to_date: parseDay(addDays(today, 1)), reason: "x", status: "APPROVED" } });
    expect(await sees(cover)).toBe(false); // Tomorrow's leave opens nothing today.
    await prisma.csmLeave.update({ where: { id: l.id }, data: { from_date: parseDay(today) } });
    expect([await sees(cover), await writes(cover), await sees(stranger), await writes(stranger)]).toEqual([true, 200, false, 403]);
    expect((await as(cover).get("/api/csm-requests/covering")).body.covering[0]).toMatchObject({ id: away.id });
    expect(JSON.stringify((await as(cover).get("/api/day-sheets")).body.rows)).toContain(`For ${away.name}, on leave`);
    // Targets stay each CSM's own.
    expect(JSON.stringify((await as(cover).get("/api/csm-targets")).body)).not.toContain(away.name);

    // Names come from the Master Library.
    const [media, area] = [{ name: uniq("Cover media ") }, { name: uniq("Cover area ") }];
    await addMasters({ media: [media.name], locations: [area.name] });
    const body = { client_name: name, date: today, stores: [{ store_name: "S1", location: area.name, items: [{ media: media.name, width_inches: 12, height_inches: 12, qty: 1, rate: 100 }] }] };
    const no = await as(stranger).post("/api/orders").send(body);
    expect(no.status, JSON.stringify(no.body)).toBe(403);
    const made = await as(cover).post("/api/orders").send(body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const saved = await prisma.order.findFirstOrThrow({ where: { client_name: name }, orderBy: { id: "desc" } });
    expect(saved).toMatchObject({ created_by: away.id, creator_name: away.name });

    await notifyUser(away.id, "Payment received", "₹100", "info", order.id);
    expect(await prisma.notification.count({ where: { user_id: cover.id, title: "Payment received", body: { contains: "on leave" } } })).toBe(1);

    await prisma.csmLeave.update({ where: { id: l.id }, data: { from_date: parseDay(addDays(today, -3)) } });
    expect((await act(away, l.id, "cancel")).status).toBe(200);
    expect(await prisma.csmLeave.findUnique({ where: { id: l.id } })).toMatchObject({ status: "APPROVED", to_date: parseDay(addDays(today, -1)) });
    expect([await sees(cover), await writes(cover)]).toEqual([false, 403]);
  });
});
