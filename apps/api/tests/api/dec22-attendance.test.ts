import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { as, makeUser, onlyActiveCcm, prisma } from "./helpers";
import { todayIst } from "../../src/utils/report-range";

/** Login and logout of field staff (change list 2026-12-22): photo, place, time, hours, review. */

type U = Awaited<ReturnType<typeof makeUser>>;
// A Monday morning: on a Sunday there is no normal login (2026-12-27).
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T06:30:00Z") });
afterAll(() => void vi.useRealTimers());
let paster: U, driver: U, ccm: U, csm: U, admin: U;

beforeAll(async () => {
  [paster, driver, ccm, csm, admin] = [await makeUser("PASTER"), await makeUser("DRIVER"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("CSM"), await makeUser("ADMIN")];
  await onlyActiveCcm(ccm);
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PLACE = JSON.stringify({ lat: 17.98, lng: 79.53, accuracy: 12 });
const send = (u: U, way: "in" | "out", body = JPEG, place: string | null = PLACE) => {
  const r = as(u).post(`/api/attendance/${way}`).set("Content-Type", "image/jpeg");
  if (place) r.set("x-place", place);
  return r.send(body);
};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

describe("login and logout", () => {
  it("keeps the photo, place and time, and counts the hours", async () => {
    const inn = await send(paster, "in");
    expect(inn.status).toBe(201);
    expect(inn.body.entry).toMatchObject({ status: "OPEN", in_lat: 17.98, in_photo: true, out_photo: false, minutes: null });
    expect((await send(paster, "in")).status).toBe(409);

    await prisma.attendance.update({ where: { id: inn.body.entry.id }, data: { in_at: hoursAgo(9) } });
    const done = await send(paster, "out");
    expect(done.body.entry).toMatchObject({ status: "DONE", out_photo: true, minutes: 540 });
    expect((await send(paster, "out")).status).toBe(409);

    const mine = await as(paster).get("/api/attendance/mine");
    expect(mine.body.open).toBeNull();
    expect(mine.body.entries.map((e: any) => e.id)).toContain(inn.body.entry.id);
  });

  it("needs a real photo and a place, and is for field staff and CSMs", async () => {
    expect((await send(driver, "in", JPEG, null)).status).toBe(400);
    expect((await send(driver, "in", JPEG, '{"lat":200,"lng":1}')).status).toBe(400);
    expect((await send(driver, "in", Buffer.from("not a photo at all"))).status).toBe(415);
    expect((await send(ccm, "in")).status).toBe(403);
    expect(await prisma.attendance.count({ where: { user_id: driver.id } })).toBe(0);
  });

  it("two taps at once log in once", async () => {
    const both = await Promise.all([send(driver, "in"), send(driver, "in")]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await send(driver, "out")).status).toBe(201);
  });
});

describe("review by Cost Control", () => {
  it("a missed logout counts no hours, and only the times the Admin approves make up for it", async () => {
    const { body } = await send(paster, "in");
    const id = body.entry.id;
    expect((await as(ccm).post(`/api/attendance/${id}/review`).send({})).status).toBe(409);
    await prisma.attendance.update({ where: { id }, data: { in_at: hoursAgo(21) } });

    const day = todayIst(hoursAgo(21));
    await prisma.attendance.update({ where: { id }, data: { day: new Date(day) } });
    const toFix = async () => (await as(ccm).get("/api/attendance/to-fix")).body.days.filter((d: any) => d.user_id === paster.id).map((d: any) => d.day.day);
    expect(await toFix()).toEqual([day]);
    expect(await prisma.attendance.findUnique({ where: { id } })).toMatchObject({ status: "NO_LOGOUT", minutes: null });
    // Only the employee hears of it, the next morning (jan01-attendance-alerts.test.ts).
    expect(await prisma.notification.count({ where: { user_id: ccm.id, link: "attendance" } })).toBe(0);

    const review = (b: object, u = ccm) => as(u).post(`/api/attendance/${id}/review`).send(b);
    expect((await review({ out_at: hoursAgo(12), note: "Forgot" })).status).toBe(400);
    expect((await review({ note: "Seen" }, paster)).status).toBe(403);
    expect((await review({ note: "Seen" })).body.entry).toMatchObject({ status: "NO_LOGOUT", review_note: "Seen" });
    // The login stays as it was; what counts is beside it.
    await prisma.attendanceRequest.create({ data: { user_id: paster.id, kind: "TIMES", day: new Date(day), to_day: new Date(day), in_at: hoursAgo(21), out_at: hoursAgo(12), reason: "Forgot", status: "APPROVED", asked_by: paster.id, decided_by: admin.id, decided_at: new Date() } });
    expect(await toFix()).toEqual([]);
    // The missed one no longer blocks the next login.
    expect((await send(paster, "in")).status).toBe(201);
    expect((await send(paster, "out")).status).toBe(201);
  });

  it("photos open for the person and the office only", async () => {
    const e = await prisma.attendance.findFirstOrThrow({ where: { user_id: paster.id }, orderBy: { id: "asc" } });
    const url = `/api/attendance/${e.id}/photo/in`;
    for (const u of [paster, ccm, admin]) expect((await as(u).get(url)).status).toBe(200);
    expect((await as(driver).get(url)).status).toBe(404);
    expect((await as(csm).get(url)).status).toBe(404); // A CSM opens only their own.
    expect((await as(csm).get("/api/attendance")).status).toBe(403);
    expect((await as(driver).get("/api/attendance")).status).toBe(403);
  });
});
