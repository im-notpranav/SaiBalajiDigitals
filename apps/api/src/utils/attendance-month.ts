import { todayIST } from "./work-allocation";

/**
 * An attendance month runs from the 21st to the 20th (owner, 2027-01-01): January 2027 is
 * 21 December to 20 January. Every register, calendar and late count goes by it. The web has the
 * same rule in lib/attendance-month.ts.
 */
const FIRST_DAY = 21;

/** The month, as YYYY-MM, that a day belongs to. */
export function attendanceMonth(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, d >= FIRST_DAY ? m : m - 1, 1)).toISOString().slice(0, 7);
}

/** `from` up to, not including, `to`. */
export function monthSpan(month: string) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return { month, from: new Date(Date.UTC(y, m - 2, FIRST_DAY)), to: new Date(Date.UTC(y, m - 1, FIRST_DAY)) };
}

/** From a web address: this month when it is missing or not a month. */
export const askedMonth = (raw: unknown) =>
  monthSpan(typeof raw === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : attendanceMonth(todayIST()));

/** 6 is "6th". */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
