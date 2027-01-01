import type { StaffDay } from "./staff-days";

/**
 * The arithmetic of a month's pay (owner, 2026-12-30; docs/planning/PAYROLL_PLAN.md). Nothing here
 * reads the database: services/payroll-month.ts collects the records and calls `payLine`.
 *
 * Every figure is in whole rupees, so the lines of a payslip always add up to its net.
 */

/** The owner's table: owing up to `to` rupees, `cut` is taken each month. */
export const LOAN_CUTS: { to: number; cut: number }[] = [
  { to: 9_999, cut: 2_000 },
  { to: 30_000, cut: 3_000 },
  { to: 50_000, cut: 5_000 },
  { to: 80_000, cut: 8_000 },
  { to: 100_000, cut: 10_000 },
  { to: 200_000, cut: 20_000 },
  { to: Infinity, cut: 25_000 },
];
/** What comes off this month for someone who owes `owed`; the last cut is only what is left. */
export function loanCut(owed: number): number {
  if (owed <= 0) return 0;
  return Math.min(owed, LOAN_CUTS.find((r) => owed <= r.to)!.cut);
}

export const DAYS_IN_PAY_MONTH = 30;

export interface DayCount {
  /** Days of the month on the staff, Sundays and holidays included. */
  employed_days: number;
  /** On the staff on every day of the month. */
  whole_month: boolean;
  /** Weekdays on the staff that have come and have a record. */
  workdays: number;
  present: number;
  half_days: number;
  leave: number;
  absent: number;
  /** Of the absent days, those with only overtime: a night's work is not the day's (owner, 2027-01-01). */
  overtime_only: number;
  /** Weekdays from before the office machines sent anything. Nobody is cut for them. */
  unrecorded: number;
  /** Weekdays nobody has said anything about, as YYYY-MM-DD. */
  blank: string[];
  overtime_minutes: number;
}
/** What payroll needs of a day (services/staff-days.ts). */
export type PayDay = Pick<StaffDay, "day" | "day_off" | "status" | "employed" | "overtime_minutes">;

/** `recorded` is the day the office machines first sent a punch, or null while they have sent none. */
export function countDays(days: PayDay[], today: string, recorded: string | null): DayCount {
  const c: DayCount = { employed_days: 0, whole_month: days.every((d) => d.employed), workdays: 0, present: 0, half_days: 0, leave: 0, absent: 0, overtime_only: 0, unrecorded: 0, blank: [], overtime_minutes: 0 };
  for (const d of days) {
    // Approved overtime is paid even on a Sunday or a holiday.
    c.overtime_minutes += d.overtime_minutes;
    if (!d.employed) continue;
    c.employed_days++;
    // Today may still bring a punch.
    if (d.day_off || d.day > today || (d.day === today && !d.status)) continue;
    if (!d.status && (!recorded || d.day < recorded)) {
      c.unrecorded++;
      continue;
    }
    c.workdays++;
    if (d.status === "PRESENT") c.present++;
    else if (d.status === "HALF_DAY") c.half_days++;
    else if (d.status === "ON_LEAVE") c.leave++;
    else if (d.status === "ABSENT") c.absent++;
    else if (d.status === "OVERTIME") {
      c.absent++;
      c.overtime_only++;
    } else c.blank.push(d.day);
  }
  return c;
}

export interface PayInput {
  salary: number;
  days: DayCount;
  /** Casual leave paid in a month. */
  paid_leave: number;
  /** Rupees an hour. */
  ot_rate: number;
  adjustments: { id: number; amount: number; reason: string }[];
  /** Paid by the end of the month and not yet cut. */
  advances: { id: number; amount: number }[];
  /** Owed at the end of the month, before this month's cut. */
  owed: number;
}
/** Every figure on a payslip; kept as it is in Payslip.line once approved. */
export interface PayLine {
  salary: number;
  day_rate: number;
  days: DayCount;
  /** Salary for the days on the staff: the full salary for a whole month. */
  base: number;
  /** Weekdays missed, a half day being 0.5, and how many of them the casual leave covers. */
  missed: number;
  leave_paid: number;
  cut_days: number;
  cut: number;
  ot_minutes: number;
  ot_rate: number;
  overtime: number;
  adjustments: { id: number; amount: number; reason: string }[];
  adjustment: number;
  gross: number;
  /** Advances taken, and what of them this salary could cover. The rest becomes a loan. */
  advances: number;
  advance_cut: number;
  owed_before: number;
  loan_cut: number;
  owed_after: number;
  net: number;
}

export function payLine(p: PayInput): PayLine {
  const d = p.days;
  const rate = p.salary / DAYS_IN_PAY_MONTH;
  const baseDays = d.whole_month ? DAYS_IN_PAY_MONTH : Math.min(DAYS_IN_PAY_MONTH, d.employed_days);
  const missed = d.absent + d.leave + d.half_days * 0.5;
  // Never came at all: nothing is paid, not even the Sundays.
  const never = d.workdays > 0 && d.absent + d.leave === d.workdays;
  const leavePaid = never ? 0 : Math.min(missed, p.paid_leave);
  const cutDays = never ? baseDays : Math.min(baseDays, missed - leavePaid);
  const base = Math.round(rate * baseDays);
  const cut = cutDays === baseDays ? base : Math.round(rate * cutDays);
  const overtime = Math.round((d.overtime_minutes / 60) * p.ot_rate);
  const adjustment = p.adjustments.reduce((s, a) => s + a.amount, 0);
  const gross = base - cut + overtime + adjustment;

  const advances = p.advances.reduce((s, a) => s + a.amount, 0);
  const advanceCut = Math.min(advances, Math.max(0, gross));
  const loan = Math.min(loanCut(p.owed), Math.max(0, gross - advanceCut));
  return {
    salary: p.salary,
    day_rate: Math.round(rate * 100) / 100,
    days: d,
    base,
    missed,
    leave_paid: leavePaid,
    cut_days: cutDays,
    cut,
    ot_minutes: d.overtime_minutes,
    ot_rate: p.ot_rate,
    overtime,
    adjustments: p.adjustments,
    adjustment,
    gross,
    advances,
    advance_cut: advanceCut,
    owed_before: p.owed,
    loan_cut: loan,
    owed_after: p.owed - loan + (advances - advanceCut),
    net: gross - advanceCut - loan,
  };
}
