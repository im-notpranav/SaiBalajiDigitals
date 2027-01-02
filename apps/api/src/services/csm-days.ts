import { prisma } from "../utils/prisma";
import { CSM_STAFF, csmDailyLogin } from "../utils/csm-requests";
import { addDays, dayKey, todayIST } from "../utils/work-allocation";
import { isLate, staffDays, type DayStatus, type StaffDay } from "./staff-days";

/**
 * Each CSM's days with their approved visits, cover and no-uniform days (owner, 2026-12-30). What a
 * day counts comes from services/staff-days.ts, as for everyone: punches on the office machine, or
 * a login and a logout with a photo for an approved visit. A day with neither is absent once the
 * CSM's number punches on a machine, and is left blank before that.
 */
export type CsmDayStatus = DayStatus | "NO_LOGIN";

export interface CsmDay extends Pick<StaffDay, "day" | "day_off" | "days" | "cut" | "late" | "early" | "late_permit" | "early_permit" | "late_no" | "source" | "minutes" | "in_at" | "out_at" | "corrected" | "corrected_by" | "asked"> {
  /** Null when nothing can be said yet, or before the person joined. */
  status: CsmDayStatus | null;
  /** Logged in away from the office with no approved visit. */
  away: boolean;
  no_uniform: boolean;
  /** The CSM who covers a leave day. */
  cover: string | null;
  visits: { id: number; client_name: string | null; area: string | null; reason: string; done: boolean }[];
  logins: {
    id: number; status: string; in_at: Date; out_at: Date | null; minutes: number | null; away: boolean; visit_id: number | null;
    in_address: string | null; out_address: string | null; in_lat: number | null; in_lng: number | null; out_lat: number | null; out_lng: number | null; out_corrected: boolean; review_note: string | null;
  }[];
}
export interface CsmMonth {
  user_id: number;
  name: string;
  days: CsmDay[];
}

/** `from` up to, not including, `to`. */
export async function csmDays(from: Date, to: Date, userId?: number): Promise<CsmMonth[]> {
  const range = { gte: from, lt: to };
  const people = await prisma.user.findMany({
    where: userId
      ? { id: userId }
      : { AND: [CSM_STAFF, { OR: [{ is_active: true, created_at: { lt: new Date(`${dayKey(to)}T00:00:00+05:30`) } }, { attendance: { some: { day: range } } }] }] },
    select: { id: true, name: true, is_active: true, created_at: true },
    orderBy: { name: "asc" },
  });
  const ids = people.map((p) => p.id);
  const [staff, logins, asks, leaves] = await Promise.all([
    staffDays(from, to, { userIds: ids, openToday: true, csms: true }),
    prisma.attendance.findMany({ where: { user_id: { in: ids }, kind: "DUTY", day: range }, orderBy: { in_at: "asc" } }),
    prisma.csmDayRequest.findMany({ where: { user_id: { in: ids }, status: "APPROVED", day: range }, orderBy: { id: "asc" } }),
    prisma.csmLeave.findMany({
      where: { user_id: { in: ids }, status: "APPROVED", from_date: { lt: to }, to_date: { gte: from } },
      select: { user_id: true, from_date: true, to_date: true, cover: { select: { name: true } } },
    }),
  ]);
  const daysOf = new Map(staff.map((p) => [p.user_id, p.days]));
  const today = todayIST();
  const daily = csmDailyLogin();

  return people.map((u) => ({
    user_id: u.id,
    name: u.name,
    days: (daysOf.get(u.id) ?? []).map(({ overtime: _, overtime_minutes: __, ...d }): CsmDay => {
      const { day, day_off } = d;
      const duty = logins.filter((a) => a.user_id === u.id && dayKey(a.day) === day);
      const own = asks.filter((r) => r.user_id === u.id && dayKey(r.day) === day);
      const leave = leaves.find((l) => l.user_id === u.id && dayKey(l.from_date) <= day && dayKey(l.to_date) >= day);
      const here = u.is_active && u.created_at < new Date(`${addDays(day, 1)}T00:00:00+05:30`);
      const status: CsmDayStatus | null =
        d.status ?? (!here || day_off ? null : leave ? "ON_LEAVE" : daily && day < today ? "NO_LOGIN" : null);
      return {
        ...d,
        status,
        away: duty.some((a) => a.away),
        no_uniform: own.some((r) => r.kind === "NO_UNIFORM"),
        cover: leave?.cover?.name ?? null,
        visits: own
          .filter((r) => r.kind === "VISIT")
          .map((r) => ({ id: r.id, client_name: r.client_name, area: r.area, reason: r.reason, done: duty.some((a) => a.visit_id === r.id && a.status === "DONE") })),
        logins: duty.map((a) => ({
          id: a.id, status: a.status, in_at: a.in_at, out_at: a.out_at, minutes: a.minutes, away: a.away, visit_id: a.visit_id,
          in_address: a.in_address, out_address: a.out_address, in_lat: a.in_lat, in_lng: a.in_lng, out_lat: a.out_lat, out_lng: a.out_lng, out_corrected: a.out_corrected, review_note: a.review_note,
        })),
      };
    }),
  }));
}

/** One CSM's totals over their days. */
export function csmTotals({ days, ...p }: CsmMonth) {
  const count = (of: (d: CsmDay) => boolean) => days.filter(of).length;
  const present = count((d) => d.status === "PRESENT");
  const half_days = count((d) => d.status === "HALF_DAY");
  return {
    ...p,
    present,
    half_days,
    days: present + half_days / 2,
    absent: count((d) => d.status === "ABSENT"),
    lates: count(isLate),
    leave: count((d) => d.status === "ON_LEAVE"),
    no_login: count((d) => d.status === "NO_LOGIN"),
    away: count((d) => d.away),
    visits: days.reduce((s, d) => s + d.visits.filter((v) => v.done).length, 0),
    no_uniform: count((d) => d.no_uniform),
  };
}
