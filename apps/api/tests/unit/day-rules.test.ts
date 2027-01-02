import { describe, expect, it } from "vitest";
import { cutLates, extraMinutes, overtimeWork, punchesByDay, workedDay, type DayRule, type Login } from "../../src/services/day-rules";
import { attendanceMonth, monthSpan } from "../../src/utils/attendance-month";
import { DEFAULT_TIMING, ownShift, roleShift, shiftProblem, timingKind, validTimings } from "../../src/utils/attendance-timing";

/** What a day counts from punches and logins (owner, 2027-01-01 and 2027-01-02). 4 January 2027 is a Monday. */
const DAY = "2027-01-04";
const at = (time: string, day = DAY) => new Date(`${day}T${time}:00+05:30`);
const OFFICE = { start: 570, end: 1140 };
const FIELD = { start: 600, end: 1260 };
const LATER = at("12:00", "2027-01-06").getTime();
const login = (from: string, to: string | null, status: Login["status"] = to ? "DONE" : "NO_LOGOUT"): Login => ({ day: DAY, status, in_at: at(from), out_at: to ? at(to) : null, minutes: to ? (at(to).getTime() - at(from).getTime()) / 60_000 : null });
const day = (rule: DayRule, punches: string[], more: Partial<Parameters<typeof workedDay>[0]> = {}) =>
  workedDay({ rule, shift: rule === "FIELD" ? FIELD : OFFICE, day: DAY, day_off: false, punches: punches.map((p) => (p.startsWith("+") ? at(p.slice(1), "2027-01-05") : at(p))), logins: [], now: LATER, ...more });

describe("overtime from the punches", () => {
  const work = (rule: DayRule, punches: string[], more: Partial<Parameters<typeof workedDay>[0]> = {}, now = LATER) => overtimeWork(day(rule, punches, { now, ...more }), DAY, now);
  it("is the time from 10 pm on a working day, and all of a night or a day off", () => {
    expect(work("OFFICE", ["09:30", "18:30"])).toBeNull();
    expect(work("OFFICE", ["09:30", "23:30"])).toEqual({ in_at: at("22:00"), out_at: at("23:30") });
    expect(work("FIELD", ["09:30", "+01:00"])).toEqual({ in_at: at("22:00"), out_at: at("01:00", "2027-01-05") });
    expect(work("OFFICE", ["20:00", "+05:00"])).toEqual({ in_at: at("20:00"), out_at: at("05:00", "2027-01-05") });
    expect(work("CSM", ["10:00", "16:00"], { day_off: true })).toEqual({ in_at: at("10:00"), out_at: at("16:00") });
  });
  it("is nothing for a few minutes, without a time out, from the phone alone, or before the day is over", () => {
    expect(work("OFFICE", ["09:30", "22:14"])).toBeNull();
    expect(work("OFFICE", ["09:30", "22:15"])).not.toBeNull();
    expect(work("OFFICE", ["10:00"], { day_off: true })).toBeNull();
    expect(work("FIELD", [], { logins: [login("09:00", "23:30")] })).toBeNull();
    expect(work("OFFICE", ["09:30", "23:30"], {}, at("05:59", "2027-01-05").getTime())).toBeNull();
  });
  it("leaves the day's end to 10 pm as extra hours that are only shown, for the office and CSMs", () => {
    const extra = (rule: DayRule, punches: string[]) => extraMinutes(rule, day(rule, punches), DAY, OFFICE);
    expect(extra("OFFICE", ["09:30", "20:00"])).toBe(60);
    expect(extra("CSM", ["09:30", "23:30"])).toBe(180);
    expect(extra("OFFICE", ["09:30", "19:00"])).toBe(0);
    expect(extra("FIELD", ["09:30", "20:00"])).toBe(0);
  });
});

describe("office staff", () => {
  it("are late one minute after the start, and early one minute before the end", () => {
    expect(day("OFFICE", ["09:30", "19:00"])).toMatchObject({ days: 1, late: false, early: false, cut: null, source: "MACHINE", minutes: 570 });
    expect(day("OFFICE", ["09:31", "19:00"])).toMatchObject({ days: 1, late: true, early: false });
    expect(day("OFFICE", ["09:30", "18:59"])).toMatchObject({ days: 1, late: false, early: true });
    // The punches in between do not matter.
    expect(day("OFFICE", ["09:30", "13:00", "13:40", "18:30"])).toMatchObject({ days: 1, minutes: 540 });
  });
  it("go by their own timing where they have one", () => {
    const shift = { start: 660, end: 1200 };
    expect(day("OFFICE", ["11:00", "20:00"], { shift })).toMatchObject({ late: false, early: false });
    expect(day("CSM", ["11:01", "19:59"], { shift })).toMatchObject({ late: true, early: true });
    // A day that ends before 4 pm is not one left early.
    expect(day("OFFICE", ["09:00", "15:00"], { shift: { start: 540, end: 900 } })).toMatchObject({ days: 1, early: false, cut: null });
  });
  it("keep the old timing and its 15 minutes for the days before 2 January 2027", () => {
    const old = (from: string, to: string) => workedDay({ rule: "OFFICE", shift: OFFICE, day: "2027-01-01", day_off: false, punches: [at(from, "2027-01-01"), at(to, "2027-01-01")], logins: [], now: LATER });
    expect(old("09:45", "18:15")).toMatchObject({ days: 1, late: false, early: false });
    expect(old("09:46", "18:14")).toMatchObject({ days: 1, late: true, early: true });
    expect(workedDay({ rule: "OFFICE", shift: OFFICE, day: "2027-01-01", day_off: false, punches: [at("18:00", "2027-01-01")], logins: [], now: LATER })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH" });
  });
  it("have the login missing when the first punch is at 4 pm or later, and that is a half day", () => {
    for (const rule of ["OFFICE", "CSM"] as const) {
      expect(day(rule, ["18:30"])).toMatchObject({ kind: "DUTY", days: 0.5, cut: "NO_IN", in_at: null, out_at: at("18:30"), late: false });
      expect(day(rule, ["16:00"])).toMatchObject({ cut: "NO_IN" });
      expect(day(rule, ["15:59"])).toMatchObject({ cut: "ONE_PUNCH", in_at: at("15:59") });
    }
    expect(day("OFFICE", ["16:30", "19:10"])).toMatchObject({ days: 0.5, cut: "NO_IN", out_at: at("19:10") });
    // Two punches on the way out are not a night's work.
    expect(day("OFFICE", ["19:05", "19:12"])).toMatchObject({ cut: "NO_IN", out_at: at("19:12") });
    expect(day("FIELD", ["18:30"])).toMatchObject({ cut: "ONE_PUNCH", in_at: at("18:30") });
    // Only times the Admin approved, a phone login, or a Sunday say otherwise.
    expect(day("OFFICE", [], { fixed: { in_at: at("16:30"), out_at: at("22:00") } })).toMatchObject({ cut: null, in_at: at("16:30") });
    expect(day("CSM", [], { logins: [login("16:30", null)] })).toMatchObject({ cut: "ONE_PUNCH" });
    expect(day("OFFICE", ["17:00"], { day_off: true })).toMatchObject({ kind: "DAY_OFF" });
    expect(day("OFFICE", ["18:30"], { now: at("18:40").getTime() })).toMatchObject({ days: null, cut: "NO_IN" });
  });
  it("have a half day at once for leaving before 4 pm, or under 5 hours, and that is shown as late but not counted", () => {
    expect(day("OFFICE", ["09:30", "15:59"])).toMatchObject({ days: 0.5, cut: "LEFT_EARLY", late: false, early: true });
    expect(day("OFFICE", ["10:00", "16:00"])).toMatchObject({ days: 1, cut: null, late: true, early: true });
    expect(day("OFFICE", ["13:31", "18:30"])).toMatchObject({ days: 0.5, cut: "SHORT", late: true, early: true });
    // Shown as late, and still not one of the month's.
    const half = day("OFFICE", ["11:00", "15:50"]);
    expect(half).toMatchObject({ days: 0.5, cut: "SHORT", late: true });
    cutLates("OFFICE", "2027-01", [half]);
    expect(half!.late_no).toBeNull();
    expect(day("OFFICE", ["11:00"])).toMatchObject({ days: 0.5, cut: "ONE_PUNCH", late: true });
    const before = (from: string, to: string) => workedDay({ rule: "OFFICE", shift: OFFICE, day: "2027-01-01", day_off: false, punches: [at(from, "2027-01-01"), at(to, "2027-01-01")], logins: [], now: LATER });
    expect(before("11:00", "15:50")).toMatchObject({ days: 0.5, late: false, early: false });
  });
  it("have a half day for a single punch, a finger held twice included", () => {
    expect(day("OFFICE", ["09:30"])).toMatchObject({ days: 0.5, cut: "ONE_PUNCH", out_at: null });
    expect(punchesByDay([at("09:30"), at("09:31")], []).get(DAY)).toHaveLength(1);
  });
  it("have nothing said against them while the day goes on", () => {
    const now = at("14:00").getTime();
    expect(day("OFFICE", ["09:50"], { now })).toMatchObject({ days: null, late: true, cut: null, out_at: null });
    // The latest punch is shown, though they may come back from lunch.
    expect(day("OFFICE", ["09:30", "13:00"], { now })).toMatchObject({ days: null, early: false, cut: null, out_at: at("13:00") });
  });
  it("are paid to 10 pm, and only overtime for a night or a day off", () => {
    expect(day("OFFICE", ["09:30", "+02:00"])).toMatchObject({ kind: "DUTY", days: 1, minutes: 750 });
    expect(day("OFFICE", ["20:00", "+05:00"])).toMatchObject({ kind: "NIGHT", days: 0 });
    expect(day("OFFICE", ["09:30", "18:30"], { day_off: true })).toMatchObject({ kind: "DAY_OFF", days: 0, late: false });
  });
});

describe("a CSM", () => {
  it("is judged by a login on the phone as by a punch", () => {
    expect(day("CSM", [], { logins: [login("10:00", "19:00")] })).toMatchObject({ days: 1, late: true, source: "PHONE" });
    expect(day("CSM", [], { logins: [login("09:30", "15:00")] })).toMatchObject({ days: 0.5, cut: "LEFT_EARLY" });
    expect(day("CSM", [], { logins: [login("09:30", null)] })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH" });
  });
  it("is never late or short on a day with an approved visit, but still needs a logout", () => {
    expect(day("CSM", [], { visit: true, logins: [login("11:00", "12:00")] })).toMatchObject({ days: 1, late: false, early: false, cut: null });
    expect(day("CSM", ["15:00", "18:30"], { visit: true })).toMatchObject({ days: 1, late: false });
    expect(day("CSM", [], { visit: true, logins: [login("11:00", null)] })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH" });
  });
});

describe("field staff", () => {
  it("keep their 8 hours, whenever they begin or leave", () => {
    expect(day("FIELD", ["06:00", "15:00"])).toMatchObject({ days: 1, minutes: 540, late: false, early: false });
    expect(day("FIELD", ["11:00", "18:30"])).toMatchObject({ days: 0.5, cut: "SHORT" });
  });
  it("are shown as late after 10 am, for information only", () => {
    expect(day("FIELD", ["10:00", "19:00"])).toMatchObject({ days: 1, late: false });
    expect(day("FIELD", ["10:01", "19:00"])).toMatchObject({ days: 1, late: true, early: false, cut: null });
    expect(day("FIELD", [], { logins: [login("10:30", "19:00")] })).toMatchObject({ days: 1, late: true });
  });
  it("are at work from the earliest to the latest of punches and logins", () => {
    expect(day("FIELD", ["09:00"], { logins: [login("10:00", "18:00")] })).toMatchObject({ days: 1, minutes: 540, in_at: at("09:00"), source: "BOTH" });
    // A punch after a forgotten logout is the end of the day.
    expect(day("FIELD", ["18:00"], { logins: [login("09:00", null)] })).toMatchObject({ days: 1, out_at: at("18:00"), cut: null });
    expect(day("FIELD", [], { logins: [login("09:00", null)] })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH" });
  });
});

describe("a login on the phone that was never logged out of", () => {
  it("is no time out, also after a punch, unless a punch or logout follows it", () => {
    for (const rule of ["OFFICE", "CSM", "FIELD"] as const) {
      expect(day(rule, ["09:50"], { logins: [login("10:10", null)] }), rule).toMatchObject({ days: 0.5, cut: "ONE_PUNCH", in_at: at("09:50"), out_at: null, source: "BOTH" });
      expect(day(rule, ["09:00", "19:10"], { logins: [login("10:10", null)] }), rule).toMatchObject({ days: 1, out_at: at("19:10"), cut: null });
      expect(day(rule, ["09:00"], { logins: [login("10:10", "19:10")] }), rule).toMatchObject({ days: 1, out_at: at("19:10"), cut: null });
    }
    expect(day("CSM", [], { logins: [login("09:30", "11:00"), login("12:00", null)] })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH", out_at: null });
    expect(day("FIELD", [], { logins: [login("09:30", "11:00"), login("12:00", null)] })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH", out_at: null });
  });
  it("leaves a full day of field staff that the logins before it made", () => {
    const logins = [login("07:00", "15:30"), login("16:30", null)];
    for (const punches of [[], ["06:55"]]) expect(day("FIELD", punches, { logins })).toMatchObject({ days: 1, cut: null, out_at: at("15:30") });
  });
  it("is still a day going on while it is open", () => {
    expect(day("CSM", ["09:50"], { logins: [{ ...login("10:10", null), status: "OPEN" }], now: at("14:00").getTime() })).toMatchObject({ days: null, cut: null, out_at: null });
  });
});

describe("late and early days of a month", () => {
  type Late = Parameters<typeof cutLates>[2][number];
  const late = (more: Partial<NonNullable<Late>> = {}): NonNullable<Late> => ({ late: true, early: false, late_ok: false, early_ok: false, late_no: null, days: 1, cut: null, ...more });
  const counted = (month: string, rule: DayRule, days: Late[]) => (cutLates(rule, month, days), days.map((d) => d && d.days));

  it("are free three times, and then every third is absent, for the office and CSMs alike", () => {
    for (const rule of ["OFFICE", "CSM"] as const) expect(counted("2027-01", rule, Array.from({ length: 12 }, () => late()))).toEqual([1, 1, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0]);
    const days = Array.from({ length: 6 }, () => late());
    cutLates("OFFICE", "2027-02", days);
    expect(days.map((d) => d.late_no)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(days[5]!.cut).toBe("LATES");
  });
  it("count a day both late and early once, and skip permitted ones, half days and days on time", () => {
    const list = () => [
      late({ early: true }), late({ late_ok: true }), late({ days: 0.5 }), late({ late: false }), null,
      late({ late: false, early: true }), late(), late(), late(),
      // Permitted to come late, but it was also left early.
      late({ late_ok: true, early: true }),
    ];
    expect(counted("2027-02", "OFFICE", list())).toEqual([1, 1, 0.5, 1, null, 1, 1, 1, 1, 0]);
  });
  it("never cut field staff", () => expect(counted("2027-02", "FIELD", Array.from({ length: 6 }, () => late()))).toEqual([1, 1, 1, 1, 1, 1]));
  it("keep the old rule in the months before: every third a half day, and absent for a CSM", () => {
    expect(counted("2026-12", "OFFICE", Array.from({ length: 6 }, () => late()))).toEqual([1, 1, 0.5, 1, 1, 0.5]);
    expect(counted("2026-12", "CSM", Array.from({ length: 3 }, () => late()))).toEqual([1, 1, 0]);
  });
});

describe("the timing", () => {
  it("is by role, and a person's own wins", () => {
    const of = (rule: DayRule, role?: string, all = DEFAULT_TIMING, on = DAY) => roleShift(all, timingKind(rule, role), on);
    expect(of("CSM")).toEqual({ start: 570, end: 1140 });
    expect(of("OFFICE", "ACCOUNTS")).toEqual({ start: 600, end: 1200 });
    expect(of("OFFICE", "PRODUCTION")).toEqual({ start: 570, end: 1140 });
    expect(of("FIELD", "ACCOUNTS")).toEqual({ start: 600, end: 1260 });
    // Each change of a person's own counts from its day on, and one without times is the role's again.
    const own = [{ from_day: new Date("2027-01-10"), shift_in: null, shift_out: null }, { from_day: new Date("2027-01-05"), shift_in: "11:00", shift_out: "20:30" }];
    expect(["2027-01-04", "2027-01-05", "2027-01-09", "2027-01-10"].map((d) => ownShift(own, d)?.start ?? null)).toEqual([null, 660, 660, null]);
    // A change counts from its own day on.
    const all = [...DEFAULT_TIMING, { ...DEFAULT_TIMING[0]!, from: "2027-02-01", CSM: { in: "10:00", out: "19:30" } }];
    expect(validTimings(all)).toBe(true);
    expect([of("CSM", undefined, all, "2027-01-31").start, of("CSM", undefined, all, "2027-02-01").start]).toEqual([570, 600]);
    expect(validTimings([...all].reverse())).toBe(false);
    expect(validTimings([DEFAULT_TIMING[0]!, { ...DEFAULT_TIMING[0]!, from: "2027-02-31" }])).toBe(false);
  });
  it("must be 5 hours or more, and end by 10 pm", () => {
    expect(shiftProblem({ in: "09:30", out: "19:00" })).toBeNull();
    for (const [from, to] of [["19:00", "09:30"], ["09:30", "14:00"], ["14:00", "22:30"], ["9:30", "19:00"]] as const) expect(shiftProblem({ in: from, out: to })).not.toBeNull();
  });
});

describe("a punch before 6 am", () => {
  const split = (...punches: [string, string][]) => Object.fromEntries([...punchesByDay(punches.map(([d, t]) => at(t, d)), [])].map(([d, p]) => [d, p.length]));
  it("closes the day before", () => expect(split([DAY, "09:30"], ["2027-01-05", "02:00"], ["2027-01-05", "09:40"])).toEqual({ [DAY]: 2, "2027-01-05": 1 }));
  it("begins its own day when the day before was finished, or empty", () => {
    expect(split([DAY, "09:30"], [DAY, "18:30"], ["2027-01-05", "05:30"])).toEqual({ [DAY]: 2, "2027-01-05": 1 });
    expect(split(["2027-01-05", "05:30"])).toEqual({ "2027-01-05": 1 });
  });
});

it("an attendance month runs from the 21st to the 20th", () => {
  expect(["2026-12-20", "2026-12-21", "2027-01-20", "2027-01-21"].map(attendanceMonth)).toEqual(["2026-12", "2027-01", "2027-01", "2027-02"]);
  const { from, to } = monthSpan("2027-01");
  expect([from, to].map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-12-21", "2027-01-21"]);
});
