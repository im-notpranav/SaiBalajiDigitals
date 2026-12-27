import { gzipSync } from "node:zlib";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../src/app";
import { deleteOldPoints, statusOf, stopTime } from "../../src/services/tracking";
import { as, makeUser, prisma } from "./helpers";

/** Location on duty (owner, 2026-12-24): starts with the login, ends with the logout, office only. */

type U = Awaited<ReturnType<typeof makeUser>>;
// A Monday morning: on a Sunday there is no normal login (2026-12-27).
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T06:40:00Z") });
afterAll(() => void vi.useRealTimers());
let paster: U, helper: U, ccm: U, admin: U, head: U, manager: U, csm: U;

beforeAll(async () => {
  [paster, helper, ccm, admin, head, manager, csm] = [
    await makeUser("PASTER"), await makeUser("HELPER"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("ADMIN"),
    await makeUser("OPERATIONS_HEAD"), await makeUser("OPERATION_MANAGER"), await makeUser("CSM"),
  ];
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const stamp = (u: U, way: "in" | "out") =>
  as(u).post(`/api/attendance/${way}`).set("Content-Type", "image/jpeg").set("x-place", '{"lat":17.98,"lng":79.53,"accuracy":12}').send(JPEG);
/** The login, moved two hours back so points can lie inside it, with the cutoff far off. */
async function onDuty(u: U) {
  const { body } = await stamp(u, "in");
  await prisma.attendance.update({ where: { id: body.entry.id }, data: { in_at: new Date(Date.now() - 2 * 3_600_000) } });
  return body.entry.id as number;
}
const farStop = (attendance_id: number) => prisma.trackSession.update({ where: { attendance_id }, data: { stop_at: new Date(Date.now() + 6 * 3_600_000) } });
const pair = (code: string) => request(app).post("/api/track/pair").send({ code, device: "Test phone" });
const push = (token: string, points: object[] = [], over: object = {}) =>
  request(app).post("/api/track/points").set("Authorization", `Bearer ${token}`).send({ now: Date.now(), state: "MOVING", battery: 80, location_ok: true, points, ...over });
const pt = (minAgo: number, lat = 17.98, more: object = {}) => ({ t: Date.now() - minAgo * 60_000, lat, lng: 79.53, acc: 8, ...more });

describe("starting", () => {
  it("needs an attendance login and is for field staff", async () => {
    expect((await as(helper).post("/api/attendance/track/code")).status).toBe(409);
    expect((await as(csm).post("/api/attendance/track/code")).status).toBe(403);
  });

  it("a code works once and only for two minutes", async () => {
    const id = await onDuty(helper);
    expect((await as(helper).get("/api/attendance/mine")).body.tracking).toBe("NOT_STARTED");
    // The cutoff is by the clock, so give this test's session room at any hour it runs.
    await prisma.trackSession.create({ data: { attendance_id: id, stop_at: new Date(Date.now() + 6 * 3_600_000) } });
    const late = await prisma.trackSession.update({ where: { attendance_id: id }, data: { code_hash: "x", code_expires_at: new Date() } });
    expect(late.token_hash).toBeNull();

    const code = await codeFor(helper, id);
    await prisma.trackSession.update({ where: { attendance_id: id }, data: { code_expires_at: new Date(Date.now() - 1) } });
    expect((await pair(code)).status).toBe(410);

    const again = await codeFor(helper, id);
    const both = await Promise.all([pair(again), pair(again)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 410]);
    const ok = both.find((r) => r.status === 201)!;
    expect(ok.body).toMatchObject({ active: true, name: helper.name });
    expect(ok.body.settings.move_every_s).toBeGreaterThan(0);
    // Neither secret is kept as it is.
    const row = await prisma.trackSession.findUniqueOrThrow({ where: { attendance_id: id } });
    expect(row.token_hash).not.toBe(ok.body.token);
    expect((await stamp(helper, "out")).status).toBe(201);
  });
});

/** A code whatever the hour: after the cutoff the route itself refuses, which has its own test. */
async function codeFor(u: U, attendanceId: number) {
  const res = await as(u).post("/api/attendance/track/code");
  if (res.status === 201) {
    await farStop(attendanceId);
    return res.body.code as string;
  }
  throw new Error(`no code: ${res.status} ${res.body.message}`);
}

describe("points", () => {
  let id: number, token: string;
  beforeAll(async () => {
    id = await onDuty(paster);
    token = (await pair(await codeFor(paster, id))).body.token;
  });
  const count = () => prisma.trackPoint.count({ where: { session: { attendance_id: id } } });

  it("keeps a batch once, even when it is sent twice or gzipped", async () => {
    const points = [pt(30), pt(20, 17.99), pt(10, 18.0, { stop: true })];
    expect((await push(token, points)).body.active).toBe(true);
    const zipped = await request(app).post("/api/track/points").set("Authorization", `Bearer ${token}`)
      .set("Content-Type", "application/json").set("Content-Encoding", "gzip")
      .serialize((x) => x as any).send(gzipSync(JSON.stringify({ now: Date.now(), state: "STILL", points })) as any);
    expect(zipped.status).toBe(200);
    expect(await count()).toBe(3);
    const s = await prisma.trackSession.findUniqueOrThrow({ where: { attendance_id: id } });
    expect(s).toMatchObject({ last_lat: 18, state: "STILL" });
  });

  it("a late batch does not move the pin back", async () => {
    await push(token, [pt(25, 17.5)]);
    expect((await prisma.trackSession.findUniqueOrThrow({ where: { attendance_id: id } })).last_lat).toBe(18);
  });

  it("drops points from before the login and corrects a wrong phone clock", async () => {
    const before = await count();
    await push(token, [pt(300)]);
    expect(await count()).toBe(before);
    const wrong = Date.now() - 24 * 3_600_000;
    await push(token, [{ ...pt(0), t: wrong - 5 * 60_000 }], { now: wrong });
    const newest = await prisma.trackPoint.findFirstOrThrow({ where: { session: { attendance_id: id } }, orderBy: { at: "desc" } });
    expect(Math.abs(Date.now() - 5 * 60_000 - newest.at.getTime())).toBeLessThan(10_000);
  });

  it("refuses a wrong token, bad places and sign-in cookies", async () => {
    expect((await push("x".repeat(43))).body).toEqual({ active: false });
    expect((await request(app).post("/api/track/points").send({})).status).toBe(403);
    expect((await push(token, [pt(1, 200)])).status).toBe(400);
    expect((await as(paster).post("/api/track/points").send({ now: Date.now(), state: "MOVING", points: [] })).status).toBe(403);
  });

  it("starting again on another phone cuts off the first", async () => {
    const next = (await pair(await codeFor(paster, id))).body.token;
    expect((await push(token)).status).toBe(403);
    expect((await push(next)).body.active).toBe(true);
    token = next;
  });

  it("shows on the map to the office only", async () => {
    for (const u of [admin, ccm, head, manager]) {
      const res = await as(u).get("/api/tracking/live");
      expect(res.status).toBe(200);
      const me = res.body.people.find((p: any) => p.user.id === paster.id);
      expect(me).toMatchObject({ status: "MOVING", track: { battery_pct: 80 } });
      expect(JSON.stringify(res.body)).not.toMatch(/token_hash|code_hash/);
    }
    expect((await as(paster).get("/api/tracking/live")).status).toBe(403);
    expect((await as(manager).get("/api/tracking/people")).body.people.map((p: any) => p.id)).toContain(paster.id);
    const { day } = await prisma.attendance.findUniqueOrThrow({ where: { id } });
    const url = `/api/tracking/route?user_id=${paster.id}&day=${day.toISOString().slice(0, 10)}`;
    const route = await as(admin).get(url);
    const times = route.body.shifts[0].points.map((p: any) => p.at);
    expect(times.length).toBe(await count());
    expect(times).toEqual([...times].sort());
    expect((await as(paster).get(url)).status).toBe(403);
    expect((await as(admin).get("/api/tracking/route?user_id=1&day=2026-99-99")).status).toBe(400);
  });

  it("a CSM sees only the people on their own jobs, on the days of those jobs", async () => {
    const { day } = await prisma.attendance.findUniqueOrThrow({ where: { id } });
    const other = await makeUser("CSM");
    const route = (u: U, d = day) => as(u).get(`/api/tracking/route?user_id=${paster.id}&day=${d.toISOString().slice(0, 10)}`);
    const seen = async (u: U) => (await as(u).get("/api/tracking/live")).body.people.map((p: any) => p.user.id);
    expect(await seen(csm)).toEqual([]);
    expect((await route(csm)).status).toBe(403);

    const span = { start_date: day, end_date: day };
    const job = await prisma.workJob.create({ data: { ...span, csm_user_id: csm.id, members: { create: { user_id: paster.id, slot_role: "PASTER", ...span } } } });
    expect(await seen(csm)).toEqual([paster.id]);
    expect((await as(csm).get("/api/tracking/people")).body.people.map((p: any) => p.id)).toEqual([paster.id]);
    expect((await route(csm)).body.shifts[0].points.length).toBe(await count());
    expect((await route(csm, new Date(day.getTime() - 86_400_000))).status).toBe(403);
    expect(await seen(other)).toEqual([]);
    expect((await route(other)).status).toBe(403);

    await prisma.workJob.update({ where: { id: job.id }, data: { status: "CANCELLED" } });
    expect(await seen(csm)).toEqual([]);
    expect((await route(csm)).status).toBe(403);
  });

  it("the logout stops the phone, and nothing after it is kept", async () => {
    expect((await stamp(paster, "out")).status).toBe(201);
    await prisma.attendance.update({ where: { id }, data: { out_at: new Date(Date.now() - 2 * 60_000) } });
    const before = await count();
    const res = await push(token, [pt(3, 18.1), pt(1, 18.2)]);
    expect(res.body).toEqual({ active: false });
    expect(await count()).toBe(before + 1);
    expect((await as(admin).get("/api/tracking/live")).body.people.map((p: any) => p.user.id)).not.toContain(paster.id);
  });

  it("points go after 90 days", async () => {
    expect(await deleteOldPoints()).toBe(0);
    expect(await deleteOldPoints(new Date(Date.now() + 91 * 86_400_000))).toBeGreaterThan(0);
    expect(await count()).toBe(0);
    expect((await prisma.trackSession.findUniqueOrThrow({ where: { attendance_id: id } })).last_lat).toBeNull();
  });
});

describe("the clock", () => {
  it("stops at 10 PM India time, eight hours on for a night login, sixteen at most", () => {
    expect(stopTime(new Date("2026-12-24T03:30:00Z")).toISOString()).toBe("2026-12-24T16:30:00.000Z");
    // 9 PM and 1 AM India time.
    expect(stopTime(new Date("2026-12-24T15:30:00Z")).toISOString()).toBe("2026-12-24T23:30:00.000Z");
    expect(stopTime(new Date("2026-12-24T19:30:00Z")).toISOString()).toBe("2026-12-25T11:30:00.000Z");
  });

  it("says when a phone has gone quiet", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);
    const s = (over: object) => ({ paired_at: ago(200), stop_at: ago(-60), last_seen_at: ago(5), state: "MOVING", location_ok: true, ...over });
    expect(statusOf(null, now)).toBe("NOT_STARTED");
    expect(statusOf(s({}), now)).toBe("MOVING");
    expect(statusOf(s({ last_seen_at: ago(25) }), now)).toBe("NO_SIGNAL");
    expect(statusOf(s({ last_seen_at: ago(45), state: "STILL" }), now)).toBe("STILL");
    expect(statusOf(s({ last_seen_at: ago(70), state: "STILL" }), now)).toBe("NO_SIGNAL");
    expect(statusOf(s({ location_ok: false }), now)).toBe("LOCATION_OFF");
    expect(statusOf(s({ stop_at: ago(1) }), now)).toBe("ENDED");
  });
});
