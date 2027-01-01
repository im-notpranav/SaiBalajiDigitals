import { describe, expect, it } from "vitest";
import { cutLates, extraMinutes, overtimeWork, punchesByDay, workedDay, type DayRule, type Login } from "../../src/services/day-rules";
import { attendanceMonth, monthSpan } from "../../src/utils/attendance-month";

/** What a day counts from punches and logins (owner, 2027-01-01). 4 January 2027 is a Monday. */
const DAY = "2027-01-04";
const at = (time: string, day = DAY) => new Date(`${day}T${time}:00+05:30`);
const LATER = at("12:00", "2027-01-06").getTime();
const login = (from: string, to: string | null, status: Login["status"] = to ? "DONE" : "NO_LOGOUT"): Login => ({ day: DAY, status, in_at: at(from), out_at: to ? at(to) : null, minutes: to ? (at(to).getTime() - at(from).getTime()) / 60_000 : null });
const day = (rule: DayRule, punches: string[], more: Partial<Parameters<typeof workedDay>[0]> = {}) =>
  workedDay({ rule, day: DAY, day_off: false, punches: punches.map((p) => (p.startsWith("+") ? at(p.slice(1), "2027-01-05") : at(p))), logins: [], now: LATER, ...more });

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
  it("leaves 6:30 to 10 pm as extra hours that are only shown, for the office and CSMs", () => {
    const extra = (rule: DayRule, punches: string[]) => extraMinutes(rule, day(rule, punches), DAY);
    expect(extra("OFFICE", ["09:30", "20:00"])).toBe(90);
    expect(extra("CSM", ["09:30", "23:30"])).toBe(210);
    expect(extra("OFFICE", ["09:30", "18:30"])).toBe(0);
    expect(extra("FIELD", ["09:30", "20:00"])).toBe(0);
  });
});

describe("office staff", () => {
  it("are on time until 9:45 and may leave from 6:15", () => {
    expect(day("OFFICE", ["09:45", "18:15"])).toMatchObject({ days: 1, late: false, early: false, cut: null, source: "MACHINE", minutes: 510 });
    expect(day("OFFICE", ["09:46", "18:30"])).toMatchObject({ days: 1, late: true, early: false });
    expect(day("OFFICE", ["09:30", "18:14"])).toMatchObject({ days: 1, late: false, early: true });
    // The punches in between do not matter.
    expect(day("OFFICE", ["09:30", "13:00", "13:40", "18:30"])).toMatchObject({ days: 1, minutes: 540 });
  });
  it("have a half day at once for leaving before 4 pm, or under 5 hours, and that is not also a late", () => {
    expect(day("OFFICE", ["09:30", "15:59"])).toMatchObject({ days: 0.5, cut: "LEFT_EARLY", late: false, early: false });
    expect(day("OFFICE", ["10:00", "16:00"])).toMatchObject({ days: 1, cut: null, late: true, early: true });
    expect(day("OFFICE", ["13:31", "18:30"])).toMatchObject({ days: 0.5, cut: "SHORT", late: false });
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
    expect(day("CSM", [], { logins: [login("10:00", "18:30")] })).toMatchObject({ days: 1, late: true, source: "PHONE" });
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
    expect(day("FIELD", ["11:00", "18:30"])).toMatchObject({ days: 0.5, cut: "SHORT", late: false });
  });
  it("are at work from the earliest to the latest of punches and logins", () => {
    expect(day("FIELD", ["09:00"], { logins: [login("10:00", "18:00")] })).toMatchObject({ days: 1, minutes: 540, in_at: at("09:00"), source: "BOTH" });
    // A punch after a forgotten logout is the end of the day.
    expect(day("FIELD", ["18:00"], { logins: [login("09:00", null)] })).toMatchObject({ days: 1, out_at: at("18:00"), cut: null });
    expect(day("FIELD", [], { logins: [login("09:00", null)] })).toMatchObject({ days: 0.5, cut: "ONE_PUNCH" });
  });
});

it("the third late or early day of a month is a half day, and absent for a CSM", () => {
  const month = () => [1, 2, 3, 4, 5, 6].map((n) => ({ late: n % 2 === 1, early: n === 1 || n === 4, days: n === 2 ? 0.5 : 1, cut: null as any }));
  // Late or early on the 1st (both, which is one), 3rd, 4th and 5th: the 4th is the third of them.
  const office = month();
  cutLates("OFFICE", office);
  expect(office.map((d) => d.days)).toEqual([1, 0.5, 1, 0.5, 1, 1]);
  expect(office[3]!.cut).toBe("LATES");
  const csm = month();
  cutLates("CSM", csm);
  expect(csm.map((d) => d.days)).toEqual([1, 0.5, 1, 0, 1, 1]);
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
