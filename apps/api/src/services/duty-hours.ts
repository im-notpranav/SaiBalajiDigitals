import type { AttendanceStatus } from "@prisma/client";

/**
 * Normal duty hours of pasters, helpers and drivers (owner, 2026-12-31): 8 hours in a day make a
 * full day, less is a half day, and at most 10 hours are counted. The real login and logout times
 * are always kept. Several logins on one day add up. A CSM's days are in services/csm-days.ts.
 */
export const FULL_DAY_MINUTES = 8 * 60;
export const MAX_DUTY_MINUTES = 10 * 60;
/** Days before this keep the old rule, so months already reported do not change: any logout is a full day. */
export const DUTY_HOURS_FROM = "2027-01-01";

type Duty = { status: AttendanceStatus; minutes: number | null };

/** What one person's duty logins of one day count, in the order they were made. */
export function dutyDay(day: string, logins: Duty[]) {
  const ruled = day >= DUTY_HOURS_FROM;
  let left = ruled ? MAX_DUTY_MINUTES : Infinity;
  /** The minutes that count of each login, in the same order. */
  const counted = logins.map((l) => {
    const n = Math.min(l.minutes ?? 0, left);
    left -= n;
    return n;
  });
  const minutes = counted.reduce((sum, n) => sum + n, 0);
  const full = ruled ? minutes >= FULL_DAY_MINUTES : logins.some((l) => l.status === "DONE");
  /** 1 = full day, 0.5 = half day, null = still logged in and not at 8 hours yet. */
  const days = full ? 1 : logins.some((l) => l.status === "OPEN") ? null : 0.5;
  return { counted, minutes, days };
}

/** When the login still open reaches a full day, or null when the hours do not matter that day. */
export function fullDayAt(day: string, logins: (Duty & { in_at: Date })[]): Date | null {
  const open = logins.find((l) => l.status === "OPEN");
  if (!open || day < DUTY_HOURS_FROM) return null;
  return new Date(open.in_at.getTime() + Math.max(0, FULL_DAY_MINUTES - dutyDay(day, logins).minutes) * 60_000);
}
