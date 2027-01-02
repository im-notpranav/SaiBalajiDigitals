import { z } from "zod";
import { NEW_RULES_FROM, type DayRule, type Shift } from "../services/day-rules";
import { dayKey } from "./work-allocation";

/**
 * The office timing by role (owner, 2027-01-02). The Admin changes it in Settings; one person may
 * have a timing of their own (PersonTiming), which wins whatever the role. Each change of either
 * keeps the day it counts from, so that the days before it stay as they were counted.
 */
export const TIMING_KINDS = ["CSM", "ACCOUNTS", "OFFICE", "FIELD"] as const;
export type TimingKind = (typeof TIMING_KINDS)[number];

const OVERTIME_FROM = "22:00";
const SHORTEST = 5 * 60;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Why a timing cannot be used, or null. Under 5 hours is a half day, and from 10 pm the work is overtime. */
export function shiftProblem(t: { in: string; out: string }): string | null {
  if (!TIME.test(t.in) || !TIME.test(t.out)) return "Give both times as hours and minutes.";
  if (t.out > OVERTIME_FROM) return "The day must end by 10 pm: work after it is overtime.";
  if (minutes(t.out) - minutes(t.in) < SHORTEST) return "The day must end at least 5 hours after it starts.";
  return null;
}

const times = z.object({ in: z.string(), out: z.string() }).strict().superRefine((t, ctx) => {
  const message = shiftProblem(t);
  if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
});
/** A day as "YYYY-MM-DD" that really exists: there is no 31 February. */
export const realDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.").refine((v) => new Date(Date.parse(`${v}T00:00:00Z`) || 0).toISOString().startsWith(v), "There is no such date.");
/** One change of the timing, and the first day it counts for. */
export const timingSchema = z.object({ from: realDay, CSM: times, ACCOUNTS: times, OFFICE: times, FIELD: times }).strict();
export type Timing = z.output<typeof timingSchema>;

export const DEFAULT_TIMING: Timing[] = [
  {
    from: NEW_RULES_FROM,
    CSM: { in: "09:30", out: "19:00" },
    ACCOUNTS: { in: "10:00", out: "20:00" },
    OFFICE: { in: "09:30", out: "19:00" },
    FIELD: { in: "10:00", out: "21:00" },
  },
];
/** What may be saved: every change in order, the first from 2 January 2027. */
export const validTimings = (v: unknown) => {
  const r = z.array(timingSchema).min(1).max(200).safeParse(v);
  return r.success && r.data[0]!.from === NEW_RULES_FROM && r.data.every((t, i) => !i || t.from > r.data[i - 1]!.from);
};

/** The timing that counts on a day. */
export const timingOn = (all: Timing[], day: string): Timing => [...all].reverse().find((t) => t.from <= day) ?? all[0]!;

export const timingKind = (rule: DayRule, role?: string): TimingKind => (rule === "OFFICE" ? (role === "ACCOUNTS" ? "ACCOUNTS" : "OFFICE") : rule);

const shiftOf = (t: { in: string; out: string }): Shift => ({ start: minutes(t.in), end: minutes(t.out) });
/** One change of a person's own timing. Both times empty: the timing of their role again. */
export interface OwnTiming {
  from_day: Date;
  shift_in: string | null;
  shift_out: string | null;
}
/** The change that counts on a day, if the person had one by then. */
export const ownTimingAt = <T extends OwnTiming>(all: T[], day: string): T | null =>
  all.filter((t) => dayKey(t.from_day) <= day).sort((a, b) => b.from_day.getTime() - a.from_day.getTime())[0] ?? null;
/** A person's own times on a day, or null for those of their role. */
export function ownTimes(all: OwnTiming[], day: string): { in: string; out: string } | null {
  const t = ownTimingAt(all, day);
  const own = t?.shift_in && t.shift_out ? { in: t.shift_in, out: t.shift_out } : null;
  return own && !shiftProblem(own) ? own : null;
}
export const ownShift = (all: OwnTiming[], day: string): Shift | null => {
  const own = ownTimes(all, day);
  return own && shiftOf(own);
};
export const roleShift = (all: Timing[], kind: TimingKind, day: string): Shift => shiftOf(timingOn(all, day)[kind]);
