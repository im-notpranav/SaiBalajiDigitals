import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as xlsx from "xlsx";
import { dutyDay, fullDayAt } from "../../src/services/duty-hours";
import { as, makeUser, prisma } from "./helpers";

/** Normal duty of field staff: 8 hours for a full day, 10 at most (owner, 2026-12-31). */

type U = Awaited<ReturnType<typeof makeUser>>;
let ccm: U;

/** India time on a day of January 2027: the 4th is a Monday. */
const iso = (day: number, hhmm: string) => new Date(`2027-01-${String(day).padStart(2, "0")}T${hhmm}:00+05:30`);
const at = (day: number, hhmm: string) => vi.setSystemTime(iso(day, hhmm));
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const stamp = async (u: U, way: "in" | "out") =>
  expect((await as(u).post(`/api/attendance/${way}`).set("Content-Type", "image/jpeg").set("x-place", '{"lat":17.98,"lng":79.53}').send(JPEG)).status).toBe(201);
async function duty(u: U, day: number, from: string, to: string) {
  at(day, from);
  await stamp(u, "in");
  at(day, to);
  await stamp(u, "out");
}
const mine = async (u: U) => (await as(u).get("/api/attendance/mine?month=2027-01")).body;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(4, "08:00");
  ccm = await makeUser("COST_CONTROL_MANAGER");
});
afterAll(() => void vi.useRealTimers());

describe("what a day's duty counts", () => {
  const done = (minutes: number) => ({ status: "DONE" as const, minutes });
  it("is a full day from exactly 8 hours, and never more than 10 hours", () => {
    expect(dutyDay("2027-01-04", [done(479)])).toMatchObject({ days: 0.5, minutes: 479 });
    expect(dutyDay("2027-01-04", [done(480)])).toMatchObject({ days: 1, minutes: 480 });
    expect(dutyDay("2027-01-04", [done(690)])).toMatchObject({ days: 1, minutes: 600 });
    expect(dutyDay("2027-01-04", [done(400), done(300)])).toEqual({ days: 1, minutes: 600, counted: [400, 200] });
  });
  it("waits for the logout while someone is logged in", () => {
    const open = { status: "OPEN" as const, minutes: null };
    expect(dutyDay("2027-01-04", [open]).days).toBeNull();
    expect(dutyDay("2027-01-04", [done(120), open]).days).toBeNull();
    expect(dutyDay("2027-01-04", [done(480), open]).days).toBe(1);
    expect(fullDayAt("2027-01-04", [{ ...done(120), in_at: iso(4, "08:00") }, { ...open, in_at: iso(4, "12:00") }])).toEqual(iso(4, "18:00"));
    expect(fullDayAt("2027-01-04", [{ ...done(480), in_at: iso(4, "08:00") }])).toBeNull();
  });
  it("leaves the days before 2027 as they were", () => {
    expect(dutyDay("2026-12-31", [done(60)])).toMatchObject({ days: 1, minutes: 60 });
    expect(dutyDay("2026-12-31", [done(690)])).toMatchObject({ days: 1, minutes: 690 });
    expect(dutyDay("2026-12-31", [{ status: "NO_LOGOUT", minutes: null }]).days).toBe(0.5);
  });
});

describe.each(["PASTER", "HELPER", "DRIVER"] as const)("a %s", (role) => {
  it("sees when the full day is reached, and the same count in the calendar, reports and Excel", async () => {
    const p = await makeUser(role);
    at(4, "09:00");
    await stamp(p, "in");
    expect((await mine(p)).full_day_at).toBe(iso(4, "17:00").toISOString());
    at(4, "13:00");
    await stamp(p, "out");
    await duty(p, 5, "09:00", "20:30");
    await duty(p, 6, "09:00", "17:00");

    const own = await mine(p);
    expect(own.full_day_at).toBeNull();
    expect([4, 5, 6].map((d) => own.days[d - 1].status)).toEqual(["HALF_DAY", "PRESENT", "PRESENT"]);
    // The real minutes stay on the entry beside what counts.
    expect(own.entries.map((e: any) => [e.minutes, e.counted, e.half_day])).toEqual([[240, 240, true], [690, 600, false], [480, 480, false]]);
    const office = (await as(ccm).get("/api/attendance?month=2027-01")).body.entries.filter((e: any) => e.user_id === p.id);
    expect(office.map((e: any) => [e.counted, e.half_day])).toEqual([[480, false], [600, false], [240, true]]);

    const report = (await as(ccm).get(`/api/attendance/report?month=2027-01&user_id=${p.id}`)).body;
    expect(report.totals[0]).toMatchObject({ full_days: 2, half_days: 1, days: 2.5, minutes: 240 + 600 + 480 });
    const file = await as(ccm).get(`/api/attendance/report/excel?month=2027-01&user_id=${p.id}`).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on("data", (c: Buffer) => parts.push(c));
      r.on("end", () => cb(null, Buffer.concat(parts)));
    });
    const rows = xlsx.utils.sheet_to_json<any[]>(xlsx.read(file.body, { type: "buffer" }).Sheets["Attendance"], { header: 1, defval: "" });
    // A half day with a logout shows its time, not "No logout".
    expect(rows.find((r) => r[0] === "04-01-2027")!.slice(2, 5)).toEqual(["Half day", expect.stringMatching(/^9:00/), expect.stringMatching(/^1:00/)]);
  });
});

it("a corrected logout under 8 hours stays a half day", async () => {
  const p = await makeUser("PASTER");
  at(7, "09:00");
  await stamp(p, "in");
  at(8, "06:00");
  const fix = async (hhmm: string) => {
    const { id } = await prisma.attendance.findFirstOrThrow({ where: { user_id: p.id } });
    expect((await as(ccm).post(`/api/attendance/${id}/review`).send({ out_at: iso(7, hhmm).toISOString(), note: "Seen on site" })).status).toBe(200);
    return (await mine(p)).days[6].status;
  };
  expect((await mine(p)).days[6].status).toBe("HALF_DAY");
  expect(await fix("15:00")).toBe("HALF_DAY");
  expect(await fix("17:00")).toBe("PRESENT");
});
