import type { AttendanceStatus } from "@prisma/client";
import { attendanceMonth } from "../utils/attendance-month";
import { addDays } from "../utils/work-allocation";
import { dutyDay } from "./duty-hours";

/**
 * What one person's day counts, from the punches on the office machines and the logins on the phone
 * (owner, 2027-01-01 and 2027-01-02). Nothing is read from the database here: services/staff-days.ts
 * does that, and utils/attendance-timing.ts says whose timing is which.
 *
 *  - FIELD (pasters, helpers, drivers): the earliest of punch and login to the latest of punch and
 *    logout, by the 8 and 10 hour rules of services/duty-hours.ts. A late start is only shown.
 *  - OFFICE (everyone else): first to last punch, against the person's timing, where one minute after
 *    the start is late. Under 5 hours, or leaving before 4 pm, is a half day at once. The first 3
 *    late or early days of a month are free, and after them every third is absent: the 6th, the 9th.
 *    One the Admin permitted is not counted, and neither is a half day, though it is shown as late. Work that begins after the day's end is a night, which
 *    is overtime and not a day's work.
 *  - CSM: as OFFICE, and a day with an approved visit is never late or short. A login on the phone
 *    counts as a punch.
 *
 * A single punch, or a missed logout, is a half day until it is corrected, also when the login on the
 * phone came after a punch: with nothing after it, nobody knows when the person left. So is a day whose first
 * punch is at 4 pm or later: that is a logout, and the login is missing. From 10 pm a working day is
 * overtime. Times the Admin approved take the place of that day's punches and logins.
 *
 * Days before 2 January 2027 keep the rules they were counted by: 9:30 am to 6:30 pm with 15 minutes
 * of grace for everyone, and no login missing.
 */
export type DayRule = "FIELD" | "OFFICE" | "CSM";
/** Why a day counts less than a full one: too few hours, left before 4 pm, no time out, no time in, or late too often in the month. */
export type CutReason = "SHORT" | "LEFT_EARLY" | "ONE_PUNCH" | "NO_IN" | "LATES";
/** The day's office timing, in minutes after midnight. */
export interface Shift {
  start: number;
  end: number;
}

/** The first day of the timing by role (owner, 2027-01-02). */
export const NEW_RULES_FROM = "2027-01-02";
const OLD_SHIFT: Shift = { start: 9 * 60 + 30, end: 18 * 60 + 30 };
const OLD_GRACE = 15;
/** The timing and the minutes of grace of a day. */
const termsOf = (day: string, shift: Shift) => (day < NEW_RULES_FROM ? { ...OLD_SHIFT, grace: OLD_GRACE, fresh: false } : { ...shift, grace: 0, fresh: true });
const SHORT_MINUTES = 5 * 60;
/** Leaving before 4 pm is a half day, however long the day was. From then on a first punch is a logout. */
const HALF_BEFORE = 16 * 60;
const NIGHT = 22 * 60;
/** A punch before this may still belong to the day before. */
const MORNING = 6 * 60;
const LATES_FOR_CUT = 3;
/** Late or early days of a month that cost nothing (owner, 2027-01-02). */
const FREE_LATES = 3;
/** A finger held twice: a second punch this soon after the first is not someone leaving. */
export const REPEAT_MS = 2 * 60_000;
const REST_MS = 8 * 3_600_000;
const LONGEST_MS = 20 * 3_600_000;

/** A time of an India-time day, in minutes after its midnight. */
const on = (day: string, minute: number) => new Date(`${day}T00:00:00+05:30`).getTime() + minute * 60_000;
const dayOf = (t: number) => new Date(t + 330 * 60_000).toISOString().slice(0, 10);

/** Nobody is still at work on this day: 6 am of the next one has passed. */
export const isOver = (day: string, now: number) => now >= on(addDays(day, 1), MORNING);

export interface Login {
  day: string;
  status: AttendanceStatus;
  in_at: Date;
  out_at: Date | null;
  minutes: number | null;
}

/**
 * The working day of each punch. One before 6 am closes the day before, unless that day had
 * nothing, was finished at least 8 hours earlier, or began more than 20 hours earlier: then
 * someone came early. `logins` are all of the person's phone logins, overtime too.
 */
export function punchesByDay(punches: Date[], logins: Pick<Login, "day" | "in_at" | "out_at">[]): Map<string, Date[]> {
  const days = new Map<string, Date[]>();
  let before = -Infinity;
  for (const at of [...punches].sort((a, b) => a.getTime() - b.getTime())) {
    const t = at.getTime();
    if (t - before < REPEAT_MS) continue;
    before = t;
    let day = dayOf(t);
    if (t < on(day, MORNING)) {
      const eve = addDays(day, -1);
      const punched = days.get(eve) ?? [];
      const phone = logins.filter((l) => l.day === eve && l.in_at.getTime() <= t);
      const times = [...punched, ...phone.flatMap((l) => (l.out_at ? [l.in_at, l.out_at] : [l.in_at]))].map((d) => d.getTime());
      const finished = punched.length % 2 === 0 && phone.every((l) => l.out_at);
      const rested = finished && t - Math.max(...times) >= REST_MS;
      if (times.length && !rested && t - Math.min(...times) <= LONGEST_MS) day = eve;
    }
    days.set(day, [...(days.get(day) ?? []), at]);
  }
  return days;
}

export interface WorkedDay {
  /** DUTY counts as the day's work. NIGHT and DAY_OFF are only overtime, once it is approved. */
  kind: "DUTY" | "NIGHT" | "DAY_OFF";
  /** Null when the login is missing: the first punch was the one on the way out. */
  in_at: Date | null;
  /** Until the day is over, the latest punch so far. */
  out_at: Date | null;
  minutes: number;
  /** 1, 0.5, 0 when it is only overtime, or null while nothing can be said yet. */
  days: number | null;
  late: boolean;
  early: boolean;
  /** The Admin permitted it, so it is shown and not counted. */
  late_ok: boolean;
  early_ok: boolean;
  /** Which one of the month's late or early days it is, when it is counted. */
  late_no: number | null;
  cut: CutReason | null;
  /** REQUEST: times the Admin approved (AttendanceRequest). */
  source: "MACHINE" | "PHONE" | "BOTH" | "REQUEST";
}

interface Given {
  rule: DayRule;
  /** The person's timing from 2 January 2027 on. Days before it have the old one. */
  shift: Shift;
  day: string;
  day_off: boolean;
  /** Of this working day (see punchesByDay), in order. */
  punches: Date[];
  /** The day's duty logins, in order. */
  logins: Login[];
  /** An approved client or site visit. */
  visit?: boolean;
  /** The phone has an overtime login that day, so punches from 10 pm belong to it. */
  overtime?: boolean;
  /** The whole day's times, as the Admin approved them. */
  fixed?: { in_at: Date; out_at: Date };
  /** Permission from the Admin to come late, or to leave early. */
  permits?: { late: boolean; early: boolean };
  now: number;
}

const isMissed = (l: Login) => l.status !== "OPEN" && !l.out_at;
const lastLogout = (logins: Login[]) => logins.map((l) => l.out_at).filter((d) => d !== null).pop() ?? null;

/** Null when the person neither punched nor logged in. */
export function workedDay({ rule, shift, day, day_off, punches: all, logins, visit = false, overtime = false, fixed, permits, now }: Given): WorkedDay | null {
  const night = on(day, NIGHT);
  const { start, end, grace, fresh } = termsOf(day, shift);
  const punches = fixed ? [fixed.in_at, fixed.out_at] : rule === "FIELD" && overtime && !day_off ? all.filter((p) => p.getTime() < night) : all;
  const plain = { late: false, early: false, late_ok: !!permits?.late, early_ok: !!permits?.early, late_no: null, cut: null } as const;
  const open = !fixed && logins.some((l) => l.status === "OPEN");
  // Office hours do not hold for a visit, nor for a Sunday or a holiday.
  const free = visit || day_off;
  // 9:30 is on time and 9:31 is late. For field staff it is only shown, and only since 2 January 2027.
  const isLate = (first: number) => (rule !== "FIELD" || fresh) && !free && first >= on(day, start + grace + 1) && first < on(day, end);

  if (!punches.length && !logins.length) return null;
  if (!punches.length) {
    if (rule !== "CSM") {
      const { minutes, days } = dutyDay(day, logins);
      // Logged in once more and never out: the logout before it is not the end of the day.
      const unknown = open || (fresh && days !== 1 && isMissed(logins[logins.length - 1]!));
      const out_at = unknown ? null : lastLogout(logins);
      const in_at = logins[0]!.in_at;
      return { ...plain, kind: "DUTY", in_at, out_at, minutes, days, late: isLate(in_at.getTime()), cut: days !== 0.5 ? null : out_at ? "SHORT" : "ONE_PUNCH", source: "PHONE" };
    }
  }

  const phone = fixed ? [] : logins.flatMap((l) => (l.out_at ? [l.in_at, l.out_at] : [l.in_at]));
  const times = [...punches, ...phone].map((d) => d.getTime()).sort((a, b) => a - b);
  const first = times[0]!;
  const last = times[times.length - 1]!;
  /** The last time is a logout, which says for itself that the person left. */
  const loggedOut = !!fixed || logins.some((l) => l.out_at?.getTime() === last);
  /** The last thing known is a login on the phone without its logout, which says when someone came, not when they left. */
  const arrived = fresh && !loggedOut && logins.some((l) => isMissed(l) && last - l.in_at.getTime() < REPEAT_MS);
  const left = loggedOut || (last - first >= REPEAT_MS && !arrived);
  const source = fixed ? "REQUEST" : !punches.length ? "PHONE" : logins.length ? "BOTH" : "MACHINE";
  // A punch does not say "in" or "out", so until the day is over the last one may not be the end.
  const going = open || (punches.length > 0 && !isOver(day, now) && !loggedOut);
  const base = { ...plain, in_at: new Date(first), out_at: left && !open ? new Date(last) : null, source } as const;

  if (day_off && !logins.length) return { ...base, kind: "DAY_OFF", minutes: 0, days: 0 };
  // A few minutes between two punches after the day's end is someone leaving, not a night's work.
  const worked = last - first >= (fresh && !fixed ? OVERTIME_FROM_MINUTES * 60_000 : 0);
  if (rule !== "FIELD" && !logins.length && left && worked && first >= on(day, end)) return { ...base, kind: "NIGHT", minutes: 0, days: 0 };
  // A login on the phone says for itself that it is one, and a visit may end at the office.
  const isLogout = fresh && !fixed && !logins.length && rule !== "FIELD" && start < HALF_BEFORE && first >= on(day, HALF_BEFORE) && !(visit && left);
  if (isLogout) return { ...base, kind: "DUTY", in_at: null, out_at: new Date(last), minutes: 0, days: going ? null : 0.5, cut: "NO_IN" };
  if (!left && rule === "FIELD" && arrived) {
    // The logins before it may have made a full day already.
    const { minutes, days } = dutyDay(day, logins);
    if (days === 1) return { ...base, kind: "DUTY", out_at: lastLogout(logins), minutes, days, late: isLate(first) };
  }
  if (!left) return { ...base, kind: "DUTY", minutes: 0, days: going ? null : 0.5, cut: going ? null : "ONE_PUNCH", late: (going || fresh) && isLate(first) };

  const minutes = Math.max(0, Math.round((Math.min(last, Math.max(first, night)) - first) / 60_000));
  const late = isLate(first);
  if (rule === "FIELD") {
    const counted = dutyDay(day, [{ status: going ? "OPEN" : "DONE", minutes }]);
    return { ...base, kind: "DUTY", minutes: counted.minutes, days: counted.days, late, cut: counted.days === 0.5 ? "SHORT" : null };
  }
  if (going) return { ...base, kind: "DUTY", minutes, days: null, late };
  if (free) return { ...base, kind: "DUTY", minutes, days: 1 };
  const early = last < on(day, end - grace);
  // A half day shows that it was late or left early too, and cutLates does not count it.
  const seen = { late: fresh && late, early: fresh && early };
  if (minutes < SHORT_MINUTES) return { ...base, ...seen, kind: "DUTY", minutes, days: 0.5, cut: "SHORT" };
  // Someone whose own day ends before 4 pm has not left early at its end.
  if (last < on(day, Math.min(HALF_BEFORE, end))) return { ...base, ...seen, kind: "DUTY", minutes, days: 0.5, cut: "LEFT_EARLY" };
  return { ...base, kind: "DUTY", minutes, days: 1, late, early };
}

/** Less than this past 10 pm is someone on the way out, not overtime. */
const OVERTIME_FROM_MINUTES = 15;

/**
 * The part of a finished day that is overtime once it is approved: a night, a Sunday or a holiday
 * in full, and on a working day the time from 10 pm. Null without a time out, and for a day known
 * only from the phone, which has an overtime login of its own.
 */
export function overtimeWork(w: WorkedDay | null, day: string, now: number): { in_at: Date; out_at: Date } | null {
  if (!w?.out_at || w.source === "PHONE" || !isOver(day, now)) return null;
  const began = w.in_at?.getTime() ?? 0;
  const from = w.kind === "DUTY" ? Math.max(began, on(day, NIGHT)) : began;
  return w.out_at.getTime() - from >= OVERTIME_FROM_MINUTES * 60_000 ? { in_at: new Date(from), out_at: w.out_at } : null;
}

/** Time after the day's end and before 10 pm on a working day. It is only shown, and never paid (owner, 2027-01-01). */
export function extraMinutes(rule: DayRule, w: WorkedDay | null, day: string, shift: Shift): number {
  if (rule === "FIELD" || w?.kind !== "DUTY" || !w.out_at || w.days === null) return 0;
  return Math.max(0, Math.floor((Math.min(w.out_at.getTime(), on(day, NIGHT)) - Math.max(w.in_at?.getTime() ?? 0, on(day, termsOf(day, shift).end))) / 60_000));
}

/** Late, or left early, without the Admin's permission. A day that is both is one. */
export const isLateDay = (d: Pick<WorkedDay, "late" | "early" | "late_ok" | "early_ok">) => (d.late && !d.late_ok) || (d.early && !d.early_ok);

/**
 * Counts the late and early days of one attendance month, given in order. The first 3 are free and
 * then every third is absent, for the whole month that 2 January 2027 is in (owner, 2027-01-02). In
 * the months before, every third was a half day, and absent for a CSM. Field staff are never cut.
 */
export function cutLates(rule: DayRule, month: string, days: (Pick<WorkedDay, "late" | "early" | "late_ok" | "early_ok" | "late_no" | "days" | "cut"> | null)[]): void {
  if (rule === "FIELD") return;
  const fresh = month >= attendanceMonth(NEW_RULES_FROM);
  let n = 0;
  for (const d of days) {
    if (!d || d.days !== 1 || !isLateDay(d)) continue;
    d.late_no = ++n;
    if (n % LATES_FOR_CUT || (fresh && n <= FREE_LATES)) continue;
    d.days = fresh || rule === "CSM" ? 0 : 0.5;
    d.cut = "LATES";
  }
}
