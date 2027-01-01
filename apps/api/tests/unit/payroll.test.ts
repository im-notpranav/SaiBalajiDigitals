import { describe, expect, it } from "vitest";
import { countDays, loanCut, payLine, type PayDay, type PayInput } from "../../src/services/payroll";
import type { DayStatus } from "../../src/services/staff-days";

/** The arithmetic of a month's pay (owner, 2026-12-30). January 2027: the 3rd, 10th, 17th, 24th and 31st are Sundays. */
const month = (marks: Record<number, DayStatus | null> = {}, { from = 1, ot = 0 } = {}): PayDay[] =>
  Array.from({ length: 31 }, (_, i) => {
    const n = i + 1;
    const sunday = new Date(Date.UTC(2027, 0, n)).getUTCDay() === 0;
    return {
      day: `2027-01-${String(n).padStart(2, "0")}`, day_off: sunday ? "Sunday" : null, status: n in marks ? marks[n]! : sunday ? "DAY_OFF" : "PRESENT",
      overtime_minutes: n === 5 ? ot : 0, employed: n >= from,
    };
  });
const pay = (over: Partial<PayInput> = {}, days = month()) => payLine({ salary: 30_000, days: countDays(days, "2027-02-01", "2026-12-31"), paid_leave: 1, ot_rate: 0, adjustments: [], advances: [], owed: 0, ...over });

describe("payLine", () => {
  it("gives the example agreed with the owner", () => {
    const l = pay({ ot_rate: 100, advances: [{ id: 1, amount: 3_000 }], owed: 40_000 }, month({ 4: "ABSENT", 5: "ABSENT", 6: "ON_LEAVE", 7: "HALF_DAY" }, { ot: 600 }));
    expect(l).toMatchObject({ base: 30_000, missed: 3.5, leave_paid: 1, cut_days: 2.5, cut: 2_500, overtime: 1_000, advance_cut: 3_000, loan_cut: 5_000, net: 20_500, owed_after: 35_000 });
  });
  it("pays the full salary for a full month, whatever its length", () => expect(pay().net).toBe(30_000));
  it("pays one missed day a month, and half of it for a half day", () => {
    expect(pay({}, month({ 4: "ABSENT" })).cut).toBe(0);
    expect(pay({}, month({ 4: "HALF_DAY" })).cut).toBe(0);
    expect(pay({}, month({ 4: "ABSENT", 5: "HALF_DAY" })).cut).toBe(500);
  });
  it("cuts nothing for a Sunday marked absent", () => expect(pay({}, month({ 3: "ABSENT", 10: "ABSENT" })).cut).toBe(0));
  it("pays nothing to someone who never came", () => {
    const all = Object.fromEntries(month().filter((d) => !d.day_off).map((d) => [Number(d.day.slice(8)), "ABSENT" as const]));
    expect(pay({ owed: 5_000 }, month(all))).toMatchObject({ net: 0, loan_cut: 0, owed_after: 5_000, leave_paid: 0 });
  });
  it("pays from the joining date, Sundays included", () => {
    const l = pay({}, month({}, { from: 17 }));
    expect(l.days.employed_days).toBe(15);
    expect(l.net).toBe(15_000);
  });
  it("turns the part of an advance the salary cannot cover into a loan", () => {
    expect(pay({ salary: 10_000, advances: [{ id: 1, amount: 12_000 }], owed: 1_000 })).toMatchObject({ advance_cut: 10_000, loan_cut: 0, net: 0, owed_after: 3_000 });
  });
  it("adds up to the net on a salary that does not divide by 30", () => {
    const l = pay({ salary: 25_001, adjustments: [{ id: 1, amount: -250, reason: "Fine" }] }, month({ 4: "ABSENT", 5: "ABSENT", 6: "HALF_DAY" }));
    expect(l.net).toBe(l.base - l.cut - 250);
    expect(Number.isInteger(l.net)).toBe(true);
  });
});

describe("countDays", () => {
  it("lists weekdays with nothing said, and leaves days to come alone", () => {
    const c = countDays(month({ 4: null, 10: null, 20: null }), "2027-01-15", "2026-12-31");
    expect(c.blank).toEqual(["2027-01-04"]);
    expect(c.workdays).toBe(13);
  });
  it("waits for today until it says something", () => {
    expect(countDays(month({ 15: null }), "2027-01-15", "2026-12-31")).toMatchObject({ workdays: 12, blank: [] });
    expect(countDays(month(), "2027-01-15", "2026-12-31").workdays).toBe(13);
  });
  it("misses a weekday with a night's overtime alone", () =>
    expect(countDays(month({ 4: "OVERTIME", 3: "OVERTIME" }), "2027-02-01", "2026-12-31")).toMatchObject({ absent: 1, overtime_only: 1, blank: [] }));
  it("cuts nobody for days before the machines sent their first punch", () => {
    const days = month({ 1: null, 2: null, 4: null, 5: "ABSENT" });
    expect(countDays(days, "2027-02-01", "2027-01-04")).toMatchObject({ unrecorded: 2, blank: ["2027-01-04"], absent: 1 });
    expect(countDays(days, "2027-02-01", null)).toMatchObject({ unrecorded: 3, blank: [] });
  });
});

it("cuts a loan by the owner's table, and never more than is owed", () => {
  const table: [number, number][] = [[0, 0], [1_500, 1_500], [9_999, 2_000], [10_000, 3_000], [30_000, 3_000], [30_500, 5_000], [50_000, 5_000], [51_000, 8_000], [80_000, 8_000], [81_000, 10_000], [100_000, 10_000], [101_000, 20_000], [200_000, 20_000], [201_000, 25_000]];
  for (const [owed, cut] of table) expect(loanCut(owed), String(owed)).toBe(cut);
});
