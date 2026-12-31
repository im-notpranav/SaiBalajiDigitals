import type { Attendance, Prisma } from "@prisma/client";
import { overtimeSpan } from "../utils/work-allocation";
import { todayIst } from "../utils/report-range";

/**
 * Overtime by login and logout (owner, 2026-12-27).
 *
 *  - Working day: one overtime, after the normal logout and from 10 pm (owner, 2026-12-31).
 *  - Sunday or public holiday: overtime only, no normal login. Two are allowed: the first starts
 *    before 9 pm and stops counting at 9 pm, the second starts from 10 pm.
 *  - Each counts at most 8 hours, to the minute, on the day it started.
 *  - No logout within 12 hours: it is closed and counts 1 hour.
 *
 * The attendance row keeps the real times, photos, places and track. The overtime entry made from
 * it at the logout keeps what counts, and waits for approval.
 */
export const OT_MAX_MINUTES = 8 * 60;
export const OT_MISSED_MINUTES = 60;
export const OT_CLOSE_HOURS = 12;
const FIRST_ENDS = 21 * 60;
/** On a working day, and for the second overtime of a day off. */
const NIGHT_STARTS = 22 * 60;

type Tx = Prisma.TransactionClient;
const IST_MS = 330 * 60_000;

/** Minutes after midnight, India time. */
export const istMinute = (d: Date) => Math.floor(((d.getTime() + IST_MS) % 86_400_000) / 60_000);
const clock = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(11, 16);
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);

/** "Sunday", the holiday's name, or null on a working day. */
export async function dayOffName(tx: Tx, day: string): Promise<string | null> {
  const holiday = await tx.publicHoliday.findUnique({ where: { day: dateOf(day) } });
  return holiday?.name ?? (dateOf(day).getUTCDay() === 0 ? "Sunday" : null);
}

/** What counts of an overtime login that has a logout. Never 0, so a real entry always shows. */
export function countedMinutes(a: { in_at: Date; day_off: boolean }, out: Date): number {
  let end = out.getTime();
  const start = istMinute(a.in_at);
  if (a.day_off && start < FIRST_ENDS) end = Math.min(end, Math.floor(a.in_at.getTime() / 60_000) * 60_000 + (FIRST_ENDS - start) * 60_000);
  return Math.max(1, Math.min(OT_MAX_MINUTES, Math.floor((end - a.in_at.getTime()) / 60_000)));
}

/** The register's own times for a login that counts `minutes`. */
export function entryTimes(inAt: Date, minutes: number) {
  const start_time = clock(inAt);
  const end_time = clock(new Date(inAt.getTime() + minutes * 60_000));
  return { start_time, end_time, minutes, start_minute: overtimeSpan(todayIst(inAt), start_time, end_time).start_minute };
}

export type OvertimeStart = { ok: true; day: string; day_off: string | null; close_first?: Attendance } | { ok: false; day_off: string | null; why: string };

/** Whether this person may start overtime now. The page shows the answer; the login enforces it. */
export async function overtimeStart(tx: Tx, userId: number, now: Date): Promise<OvertimeStart> {
  const day = todayIst(now);
  const day_off = await dayOffName(tx, day);
  const no = (why: string): OvertimeStart => ({ ok: false, day_off, why });
  const rows = await tx.attendance.findMany({ where: { user_id: userId, OR: [{ day: dateOf(day) }, { status: "OPEN" }] } });
  const open = rows.find((r) => r.status === "OPEN");
  const minute = istMinute(now);
  const isFirst = (r: Attendance) => r.day_off && istMinute(r.in_at) < FIRST_ENDS;
  const today = rows.filter((r) => r.kind === "OVERTIME" && r.day.getTime() === dateOf(day).getTime());

  if (day_off && minute >= NIGHT_STARTS && open?.kind === "OVERTIME" && isFirst(open) && today.includes(open)) {
    // The first one was never logged out of: it closes as a missed logout and the second starts.
    return { ok: true, day, day_off, close_first: open };
  }
  if (open) return no(open.kind === "DUTY" ? "Log out of your normal duty first." : "You are already on overtime. Log out of it first.");
  if (!day_off) {
    if (today.length) return no("You have already done overtime today. One is allowed on a working day.");
    if (!rows.some((r) => r.kind === "DUTY" && r.status === "DONE" && r.day.getTime() === dateOf(day).getTime())) return no("Overtime starts after your normal login and logout for the day.");
    if (minute < NIGHT_STARTS) return no("Overtime starts at 10 pm.");
    return { ok: true, day, day_off };
  }
  if (minute < FIRST_ENDS) return today.length ? no("You have already done the first overtime today. The next one starts at 10 pm.") : { ok: true, day, day_off };
  if (minute < NIGHT_STARTS) return no("The next overtime starts at 10 pm.");
  return today.some((r) => !isFirst(r)) ? no("You have already done both overtimes today.") : { ok: true, day, day_off };
}

/** The work as written at the login and the logout, in one line for lists and exports. */
const workOf = (a: Pick<Attendance, "in_details" | "out_details">) => [...new Set([a.in_details, a.out_details].filter(Boolean))].join(" / ") || null;

/** Puts a finished or missed overtime login in the register, waiting for approval. */
export async function addOvertimeEntry(tx: Tx, a: Attendance, missed: boolean) {
  const minutes = missed ? OT_MISSED_MINUTES : countedMinutes(a, a.out_at!);
  return tx.overtimeEntry.create({
    data: { user_id: a.user_id, work_date: a.day, ...entryTimes(a.in_at, minutes), remarks: workOf(a), attendance_id: a.id, missed_logout: missed, created_by: a.user_id },
  });
}

/** Closes an overtime login nobody logged out of. False when it was closed a moment ago. */
export async function closeMissedOvertime(tx: Tx, a: Attendance): Promise<boolean> {
  const { count } = await tx.attendance.updateMany({ where: { id: a.id, status: "OPEN" }, data: { status: "NO_LOGOUT" } });
  if (count) await addOvertimeEntry(tx, a, true);
  return count > 0;
}

