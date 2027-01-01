import type { AttendanceStatus } from "@prisma/client";
import { addDays } from "../utils/work-allocation";
import { dutyDay } from "./duty-hours";

/**
 * What one person's day counts, from the punches on the office machines and the logins on the phone
 * (owner, 2027-01-01). Nothing is read from the database here: services/staff-days.ts does that.
 *
 *  - FIELD (pasters, helpers, drivers): the earliest of punch and login to the latest of punch and
 *    logout, by the 8 and 10 hour rules of services/duty-hours.ts.
 *  - OFFICE (everyone else): first to last punch, against 9:30 am to 6:30 pm with 15 minutes of
 *    grace. Under 5 hours, or leaving before 4 pm, is a half day at once. Every third late or early
 *    day of a month is a half day too. Work that begins after 6:30 pm is a night, which is overtime
 *    and not a day's work.
 *  - CSM: as OFFICE, but the third late or early day of a month is absent, and a day with an
 *    approved visit is never late or short. A login on the phone counts as a punch.
 *
 * A single punch, or a missed logout, is a half day until it is corrected. From 10 pm a working day
 * is overtime. Times the Admin approved take the place of that day's punches and logins.
 */
export type DayRule = "FIELD" | "OFFICE" | "CSM";
/** Why a day counts less than a full one: too few hours, left before 4 pm, no time out, or the third late of the month. */
export type CutReason = "SHORT" | "LEFT_EARLY" | "ONE_PUNCH" | "LATES";

const START = 9 * 60 + 30;
const END = 18 * 60 + 30;
const GRACE = 15;
const SHORT_MINUTES = 5 * 60;
/** Leaving before 4 pm is a half day, however long the day was. */
const HALF_BEFORE = 16 * 60;
const NIGHT = 22 * 60;
/** A punch before this may still belong to the day before. */
const MORNING = 6 * 60;
const LATES_FOR_CUT = 3;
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
  in_at: Date;
  /** Until the day is over, the latest punch so far. */
  out_at: Date | null;
  minutes: number;
  /** 1, 0.5, 0 when it is only overtime, or null while nothing can be said yet. */
  days: number | null;
  late: boolean;
  early: boolean;
  cut: CutReason | null;
  /** REQUEST: times the Admin approved (AttendanceRequest). */
  source: "MACHINE" | "PHONE" | "BOTH" | "REQUEST";
}

interface Given {
  rule: DayRule;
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
  now: number;
}

/** Null when the person neither punched nor logged in. */
export function workedDay({ rule, day, day_off, punches: all, logins, visit = false, overtime = false, fixed, now }: Given): WorkedDay | null {
  const night = on(day, NIGHT);
  const punches = fixed ? [fixed.in_at, fixed.out_at] : rule === "FIELD" && overtime && !day_off ? all.filter((p) => p.getTime() < night) : all;
  const plain = { late: false, early: false, cut: null } as const;
  const open = !fixed && logins.some((l) => l.status === "OPEN");

  if (!punches.length && !logins.length) return null;
  if (!punches.length) {
    const out_at = open ? null : (logins.map((l) => l.out_at).filter((d) => d !== null).pop() ?? null);
    if (rule !== "CSM") {
      const { minutes, days } = dutyDay(day, logins);
      return { ...plain, kind: "DUTY", in_at: logins[0]!.in_at, out_at, minutes, days, cut: days !== 0.5 ? null : out_at ? "SHORT" : "ONE_PUNCH", source: "PHONE" };
    }
  }

  const phone = fixed ? [] : logins.flatMap((l) => (l.out_at ? [l.in_at, l.out_at] : [l.in_at]));
  const times = [...punches, ...phone].map((d) => d.getTime()).sort((a, b) => a - b);
  const first = times[0]!;
  const last = times[times.length - 1]!;
  /** The last time is a logout, which says for itself that the person left. */
  const loggedOut = !!fixed || logins.some((l) => l.out_at?.getTime() === last);
  const left = last - first >= REPEAT_MS || loggedOut;
  const source = fixed ? "REQUEST" : !punches.length ? "PHONE" : logins.length ? "BOTH" : "MACHINE";
  // A punch does not say "in" or "out", so until the day is over the last one may not be the end.
  const going = open || (punches.length > 0 && !isOver(day, now) && !loggedOut);
  // Office hours do not hold for a visit, nor for a Sunday or a holiday.
  const free = visit || day_off;
  const base = { ...plain, in_at: new Date(first), out_at: left && !open ? new Date(last) : null, source } as const;

  if (day_off && !logins.length) return { ...base, kind: "DAY_OFF", minutes: 0, days: 0 };
  if (rule !== "FIELD" && !logins.length && left && first >= on(day, END)) return { ...base, kind: "NIGHT", minutes: 0, days: 0 };
  if (!left) return { ...base, kind: "DUTY", minutes: 0, days: going ? null : 0.5, cut: going ? null : "ONE_PUNCH", late: going && isLate(rule, free, day, first) };

  const minutes = Math.max(0, Math.round((Math.min(last, Math.max(first, night)) - first) / 60_000));
  if (rule === "FIELD") {
    const counted = dutyDay(day, [{ status: going ? "OPEN" : "DONE", minutes }]);
    return { ...base, kind: "DUTY", minutes: counted.minutes, days: counted.days, cut: counted.days === 0.5 ? "SHORT" : null };
  }
  const late = isLate(rule, free, day, first);
  if (going) return { ...base, kind: "DUTY", minutes, days: null, late };
  if (free) return { ...base, kind: "DUTY", minutes, days: 1 };
  if (minutes < SHORT_MINUTES) return { ...base, kind: "DUTY", minutes, days: 0.5, cut: "SHORT" };
  if (last < on(day, HALF_BEFORE)) return { ...base, kind: "DUTY", minutes, days: 0.5, cut: "LEFT_EARLY" };
  return { ...base, kind: "DUTY", minutes, days: 1, late, early: last < on(day, END - GRACE) };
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
  const from = w.kind === "DUTY" ? Math.max(w.in_at.getTime(), on(day, NIGHT)) : w.in_at.getTime();
  return w.out_at.getTime() - from >= OVERTIME_FROM_MINUTES * 60_000 ? { in_at: new Date(from), out_at: w.out_at } : null;
}

/** Time after 6:30 pm and before 10 pm on a working day. It is only shown, and never paid (owner, 2027-01-01). */
export function extraMinutes(rule: DayRule, w: WorkedDay | null, day: string): number {
  if (rule === "FIELD" || w?.kind !== "DUTY" || !w.out_at || w.days === null) return 0;
  return Math.max(0, Math.floor((Math.min(w.out_at.getTime(), on(day, NIGHT)) - Math.max(w.in_at.getTime(), on(day, END))) / 60_000));
}

/** 9:45 is on time, 9:46 is late. */
const isLate = (rule: DayRule, free: boolean, day: string, first: number) => rule !== "FIELD" && !free && first >= on(day, START + GRACE + 1) && first < on(day, END);

/** Makes every third late or early day of one month a half day, or absent for a CSM. The days are in order. */
export function cutLates(rule: DayRule, days: (Pick<WorkedDay, "late" | "early" | "days" | "cut"> | null)[]): void {
  let n = 0;
  for (const d of days) {
    if (!d || d.days !== 1 || !(d.late || d.early) || ++n % LATES_FOR_CUT) continue;
    d.days = rule === "CSM" ? 0 : 0.5;
    d.cut = "LATES";
  }
}
