import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { countedMinutes } from "../../src/services/overtime";
import { closeMissedLogouts } from "../../src/services/attendance";
import { phoneSettings, stopTime } from "../../src/services/tracking";
import { setSetting } from "../../src/utils/app-settings";
import { as, makeUser, onlyActiveCcm, prisma } from "./helpers";

/** Overtime by login and logout, half days, holidays, the monthly report (owner, 2026-12-27); from 10 pm on a working day (2026-12-31). */

type U = Awaited<ReturnType<typeof makeUser>>;
let ccm: U, pm: U, admin: U, csm: U, head: U;

/** India time on a day of January 2027: the 4th is a Monday, the 10th a Sunday. */
const at = (day: number, hhmm: string) => vi.setSystemTime(new Date(`2027-01-${String(day).padStart(2, "0")}T${hhmm}:00+05:30`));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  [ccm, pm, admin, csm, head] = [
    await makeUser("COST_CONTROL_MANAGER"), await makeUser("OPERATION_MANAGER"), await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("OPERATIONS_HEAD"),
  ];
  await onlyActiveCcm(ccm);
});
beforeEach(() => at(4, "09:00"));
afterAll(() => void vi.useRealTimers());

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PLACE = '{"lat":17.98,"lng":79.53,"accuracy":12}';
const send = (u: U, path: string, details: string | null = null, place: string | null = PLACE) => {
  const r = as(u).post(`/api/attendance/${path}`).set("Content-Type", "image/jpeg");
  if (place) r.set("x-place", place);
  if (details) r.set("x-work-details", encodeURIComponent(details));
  return r.send(JPEG);
};
const otIn = (u: U) => send(u, "overtime/in", "Board fixing");
const otOut = (u: U) => send(u, "overtime/out", "Board fixed");
const entryOf = (u: U) => prisma.overtimeEntry.findFirstOrThrow({ where: { user_id: u.id }, orderBy: { id: "desc" } });
const decide = (u: U, id: number, status = "APPROVED", reason?: string) => as(u).put("/api/overtime/decision").send({ ids: [id], status, reason });
/** A full working day, 9 to 6. */
async function workday(u: U, day = 4) {
  at(day, "09:00");
  expect((await send(u, "in")).status).toBe(201);
  at(day, "18:00");
  expect((await send(u, "out")).status).toBe(201);
}

describe("overtime on a working day", () => {
  it("starts from 10 pm after the normal logout, once, with photo, place and work details", async () => {
    const p = await makeUser("PASTER");
    expect((await otIn(p)).status).toBe(409);
    await send(p, "in");
    expect((await otIn(p)).body.message).toMatch(/normal duty first/);
    at(4, "18:00");
    await send(p, "out");
    expect((await as(p).get("/api/attendance/mine")).body.overtime).toEqual({ can_start: false, why: "Overtime starts at 10 pm." });
    at(4, "21:59");
    expect((await otIn(p)).body.message).toBe("Overtime starts at 10 pm.");
    at(4, "22:00");
    expect((await as(p).get("/api/attendance/mine")).body.overtime).toEqual({ can_start: true, why: null });

    expect((await send(p, "overtime/in")).status).toBe(400);
    expect((await send(p, "overtime/in", "Board fixing", null)).status).toBe(400);
    expect((await send(csm, "overtime/in", "Board fixing")).status).toBe(403);
    expect((await otIn(p)).body.entry).toMatchObject({ kind: "OVERTIME", status: "OPEN", in_details: "Board fixing", in_photo: true });
    expect(await prisma.notification.count({ where: { user_id: pm.id, title: `${p.name} started overtime` } })).toBe(1);
    // Neither login nor the normal logout works while on overtime.
    expect((await send(p, "in")).status).toBe(409);
    expect((await send(p, "out")).status).toBe(409);
    expect((await send(p, "overtime/out")).status).toBe(400);

    at(4, "23:40");
    const done = await otOut(p);
    expect(done.body.entry).toMatchObject({ status: "DONE", out_details: "Board fixed", overtime: { minutes: 100, status: "PENDING" } });
    expect(await entryOf(p)).toMatchObject({ start_time: "22:00", end_time: "23:40", minutes: 100, remarks: "Board fixing / Board fixed" });
    expect((await otIn(p)).body.message).toMatch(/One is allowed/);
  });

  it("two taps at once start one overtime, and make one entry", async () => {
    const p = await makeUser("PASTER");
    await workday(p);
    at(4, "22:00");
    expect((await Promise.all([otIn(p), otIn(p)])).map((r) => r.status).sort()).toEqual([201, 409]);
    at(4, "23:00");
    expect((await Promise.all([otOut(p), otOut(p)])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.overtimeEntry.count({ where: { user_id: p.id } })).toBe(1);
  });

  it("counts at most 8 hours, on the day it started", async () => {
    const p = await makeUser("HELPER");
    await workday(p);
    at(4, "22:00");
    await otIn(p);
    at(5, "07:30");
    await otOut(p);
    const e = await entryOf(p);
    expect(e).toMatchObject({ minutes: 480, start_time: "22:00", end_time: "06:00" });
    expect(e.work_date.toISOString().slice(0, 10)).toBe("2027-01-04");
  });
});

describe("overtime on Sundays and holidays", () => {
  it("has no normal login, and allows one before 9 pm and one from 10 pm", async () => {
    const p = await makeUser("PASTER");
    at(10, "14:00");
    expect((await send(p, "in")).body.message).toMatch(/Sunday/);
    expect((await as(p).get("/api/attendance/mine")).body).toMatchObject({ day_off: "Sunday", overtime: { can_start: true } });
    expect((await otIn(p)).status).toBe(201);
    at(10, "21:30");
    await otOut(p);
    // Stops counting at 9 pm.
    expect(await entryOf(p)).toMatchObject({ minutes: 420, end_time: "21:00" });
    expect((await otIn(p)).body.message).toMatch(/10 pm/);
    at(10, "22:00");
    expect((await otIn(p)).status).toBe(201);
    at(11, "05:00");
    await otOut(p);
    const e = await entryOf(p);
    expect(e.minutes).toBe(420);
    expect(e.work_date.toISOString().slice(0, 10)).toBe("2027-01-10");
  });

  it("one before 9 pm only, even if it was short", async () => {
    const p = await makeUser("PASTER");
    at(10, "09:00");
    await otIn(p);
    at(10, "10:00");
    await otOut(p);
    expect((await otIn(p)).status).toBe(409);
  });

  it("the 10 pm overtime closes a forgotten first one with 1 hour", async () => {
    const p = await makeUser("PASTER");
    at(10, "15:00");
    await otIn(p);
    at(10, "22:05");
    expect((await otIn(p)).status).toBe(201);
    const first = await prisma.overtimeEntry.findFirstOrThrow({ where: { user_id: p.id } });
    expect(first).toMatchObject({ minutes: 60, missed_logout: true, status: "PENDING" });
    expect(await prisma.attendance.count({ where: { user_id: p.id, status: "OPEN" } })).toBe(1);
  });

  it("a public holiday the Admin adds works as a Sunday", async () => {
    const p = await makeUser("DRIVER");
    expect((await as(pm).post("/api/holidays").send({ day: "2027-01-14", name: "Sankranti" })).status).toBe(403);
    expect((await as(admin).post("/api/holidays").send({ day: "2027-02-31", name: "Bad" })).status).toBe(400);
    const made = await as(admin).post("/api/holidays").send({ day: "2027-01-14", name: "Sankranti" });
    expect(made.status).toBe(201);
    expect((await as(admin).post("/api/holidays").send({ day: "2027-01-14", name: "Again" })).status).toBe(409);
    at(14, "10:00");
    expect((await send(p, "in")).body.message).toMatch(/Sankranti/);
    expect((await as(admin).delete(`/api/holidays/${made.body.id}`)).status).toBe(200);
    expect((await send(p, "in")).status).toBe(201);
  });
});

describe("a missed overtime logout", () => {
  it("closes after 12 hours with 1 hour, and the Production Manager can enter the real time", async () => {
    const p = await makeUser("PASTER");
    await workday(p);
    at(4, "22:00");
    await otIn(p);
    at(5, "09:59");
    await closeMissedLogouts();
    expect(await prisma.overtimeEntry.count({ where: { user_id: p.id } })).toBe(0);
    at(5, "10:01");
    await Promise.all([closeMissedLogouts(), closeMissedLogouts()]);
    const e = await entryOf(p);
    expect(e).toMatchObject({ minutes: 60, missed_logout: true, status: "PENDING", end_time: "23:00" });
    expect(await prisma.overtimeEntry.count({ where: { user_id: p.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { user_id: p.id, title: "Overtime logout missed" } })).toBe(1);

    at(5, "11:00");
    const edit = (u: U, b: object) => as(u).put(`/api/overtime/${e.id}`).send(b);
    const real = "2027-01-05T01:30:00+05:30";
    expect((await edit(ccm, { out_at: real, reason: "Saw the photos" })).status).toBe(403);
    expect((await edit(pm, { out_at: real })).status).toBe(400);
    expect((await edit(pm, { minutes: 120, reason: "Saw the photos" })).status).toBe(403);
    expect((await edit(pm, { out_at: "2027-01-05T10:30:00+05:30", reason: "Saw the photos" })).status).toBe(400);
    const ok = await edit(pm, { out_at: real, reason: "Saw the photos" });
    expect(ok.body).toMatchObject({ minutes: 210, missed_logout: true, edit_reason: "Saw the photos", login: { status: "DONE", out_corrected: true } });
  });
});

describe("deciding", () => {
  let p: U, id: number;
  beforeAll(async () => {
    p = await makeUser("PASTER");
    await workday(p);
    at(4, "22:00");
    await otIn(p);
    at(5, "00:00");
    await otOut(p);
    id = (await entryOf(p)).id;
  });

  it("Cost Control sees nothing of it, photos included, until it is approved", async () => {
    at(5, "01:00");
    const a = (await entryOf(p)).attendance_id;
    const seen = async (u: U) => (await as(u).get("/api/overtime?from=2027-01-01&to=2027-01-31")).body.entries.some((e: any) => e.id === id);
    const report = async () => (await as(ccm).get(`/api/attendance/report?month=2027-01&user_id=${p.id}`)).body;
    expect(await seen(ccm)).toBe(false);
    expect((await as(ccm).get("/api/overtime?status=PENDING&from=2027-01-01&to=2027-01-31")).body.entries.every((e: any) => e.status === "APPROVED")).toBe(true);
    expect((await as(ccm).get(`/api/attendance/${a}/photo/in`)).status).toBe(404);
    expect((await as(ccm).get("/api/attendance?month=2027-01")).body.entries.some((e: any) => e.id === a)).toBe(false);
    expect((await as(ccm).get(`/api/tracking/route?user_id=${p.id}&day=2027-01-04`)).body.shifts).toHaveLength(1);
    expect((await report()).totals[0]).toMatchObject({ full_days: 1, overtime_minutes: 0 });
    expect(await seen(pm)).toBe(true);
    expect((await as(pm).get(`/api/attendance/${a}/photo/in`)).status).toBe(200);

    expect((await decide(ccm, id)).status).toBe(403);
    expect((await decide(head, id)).status).toBe(403);
    expect((await decide(pm, id)).status).toBe(200);
    expect(await seen(ccm)).toBe(true);
    expect((await as(ccm).get(`/api/attendance/${a}/photo/in`)).status).toBe(200);
    expect((await as(ccm).get(`/api/tracking/route?user_id=${p.id}&day=2027-01-04`)).body.shifts).toHaveLength(2);
    expect((await report()).rows).toMatchObject([{ day: "2027-01-04", days: 1, minutes: 540, overtime_minutes: 120, overtime: [{ minutes: 120 }] }]);
    expect((await decide(admin, id)).status).toBe(400);
  });

  it("the Admin can change the hours of an approved one, up to 8", async () => {
    expect((await as(admin).put(`/api/overtime/${id}`).send({ minutes: 481, reason: "Agreed" })).status).toBe(400);
    const r = await as(admin).put(`/api/overtime/${id}`).send({ minutes: 90, reason: "Agreed" });
    expect(r.body).toMatchObject({ minutes: 90, end_time: "23:30", status: "APPROVED", editor: { id: admin.id } });
  });

  it("the Admin may approve as backup, and a rejection tells the person why", async () => {
    const q = await makeUser("HELPER");
    await workday(q);
    at(4, "22:00");
    await otIn(q);
    at(4, "23:00");
    await otOut(q);
    const e = await entryOf(q);
    expect((await decide(pm, e.id, "REJECTED")).status).toBe(400);
    expect((await decide(admin, e.id, "REJECTED", "No work was given")).status).toBe(200);
    const n = await prisma.notification.findFirstOrThrow({ where: { user_id: q.id, title: "Overtime rejected" } });
    expect(n.body).toContain("No work was given");
  });

  it("nobody decides their own, and only the Admin decides old typed entries", async () => {
    const both = await prisma.user.update({ where: { id: (await makeUser("OPERATION_MANAGER")).id }, data: { extra_roles: ["DRIVER"] } });
    const row = (user_id: number, start_minute: number) =>
      prisma.overtimeEntry.create({ data: { user_id, work_date: new Date("2027-01-02"), start_time: "19:00", end_time: "20:00", minutes: 60, start_minute } });
    expect((await decide(both, (await row(both.id, 1000)).id)).status).toBe(403);
    const typed = await row(p.id, 1000);
    expect((await decide(pm, typed.id)).status).toBe(403);
    expect((await decide(admin, typed.id)).status).toBe(200);
  });

  it("the old way of typing overtime in is gone", async () => {
    expect((await as(pm).post("/api/overtime").send({ user_ids: [p.id], work_date: "2027-01-04", start_time: "19:00", end_time: "20:00" })).status).toBe(404);
  });
});

describe("half days and the report", () => {
  it("a missed normal logout is a half day until the time is entered", async () => {
    const p = await makeUser("PASTER");
    await send(p, "in");
    at(5, "05:01");
    const report = async () => (await as(ccm).get(`/api/attendance/report?month=2027-01&user_id=${p.id}`)).body;
    expect(await report()).toMatchObject({ rows: [{ days: 0.5, out_at: null }], totals: [{ half_days: 1, full_days: 0, days: 0.5 }] });
    const fix = { kind: "TIMES", day: "2027-01-04", out_time: "18:00", reason: "Seen on site", user_id: p.id };
    for (const u of [csm, pm]) expect((await as(u).post("/api/attendance-requests").send(fix)).status).toBe(403);
    const asked = await as(ccm).post("/api/attendance-requests").send(fix);
    expect(asked.status).toBe(201);
    expect(await report()).toMatchObject({ totals: [{ half_days: 1 }] });
    expect((await as(admin).post(`/api/attendance-requests/${asked.body.request.id}/approve`).send({})).status).toBe(200);
    expect(await report()).toMatchObject({ rows: [{ days: 1, minutes: 540 }], totals: [{ full_days: 1, half_days: 0 }] });
  });

  it("a proper logout later the same day does not make up for under 8 hours", async () => {
    const p = await makeUser("PASTER");
    const day = new Date("2027-01-04");
    const place = { in_lat: 1, in_lng: 1 };
    await prisma.attendance.createMany({
      data: [
        { user_id: p.id, day, status: "NO_LOGOUT", in_at: new Date("2027-01-04T03:30:00Z"), ...place },
        { user_id: p.id, day, status: "DONE", in_at: new Date("2027-01-04T08:30:00Z"), out_at: new Date("2027-01-04T12:30:00Z"), minutes: 240, ...place },
      ],
    });
    expect((await as(admin).get(`/api/attendance/report?month=2027-01&user_id=${p.id}`)).body.rows).toMatchObject([{ days: 0.5, minutes: 240 }]);
    expect((await as(csm).get("/api/attendance/report")).status).toBe(403);
  });
});

describe("tracking", () => {
  it("the Admin sets the minutes, and the phone gets them", async () => {
    const put = (u: U, n: unknown) => as(u).put("/api/admin/tracking").send({ track_minutes: n });
    expect((await put(pm, 5)).status).toBe(403);
    for (const bad of [0, 61, 2.5, "5"]) expect((await put(admin, bad)).status).toBe(400);
    expect((await put(admin, 15)).body).toEqual({ track_minutes: 15 });
    await setSetting("track_minutes", 1, null);
    expect(phoneSettings(15)).toMatchObject({ move_every_s: 900, batch_s: 900, upload_every_s: 900 });
    expect(phoneSettings(1)).toMatchObject({ move_every_s: 60, batch_s: 180, upload_every_s: 300 });
  });

  it("runs through overtime, past the 10 pm cutoff of normal duty", async () => {
    const p = await makeUser("PASTER");
    await workday(p);
    at(4, "22:00");
    await otIn(p);
    const now = new Date();
    expect(stopTime(now, "OVERTIME").getTime() - now.getTime()).toBe(12 * 3_600_000);
    expect((await as(p).post("/api/attendance/track/code")).status).toBe(201);
    const live = async (u: U) => (await as(u).get("/api/tracking/live")).body.people.some((x: any) => x.user.id === p.id);
    expect(await live(pm)).toBe(true);
    expect(await live(ccm)).toBe(false);
    await otOut(p);
  });
});

it("counts to the minute", () => {
  const a = { in_at: new Date("2027-01-10T20:30:40+05:30"), day_off: true };
  expect(countedMinutes(a, new Date("2027-01-10T23:00:00+05:30"))).toBe(29);
  expect(countedMinutes(a, new Date("2027-01-10T20:30:50+05:30"))).toBe(1);
});
