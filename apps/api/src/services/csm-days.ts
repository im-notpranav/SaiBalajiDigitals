import { prisma } from "../utils/prisma";
import { CSM_STAFF, csmDailyLogin } from "../utils/csm-requests";
import { addDays, dayKey, todayIST } from "../utils/work-allocation";

/**
 * Each CSM's days, worked out from their logins, approved visits, leave, Sundays and public
 * holidays (owner, 2026-12-30). A login and a logout, each with a photo, make a day present; a
 * missed logout makes it a half day until the Admin enters the time. A punch on the office machine
 * counts as well, but is not known here, so a day with no login is never called absent. While the
 * app login is only for visits, such a day is left blank.
 */
export type CsmDayStatus = "PRESENT" | "HALF_DAY" | "ON_LEAVE" | "DAY_OFF" | "NO_LOGIN";

export interface CsmDay {
  day: string;
  /** "Sunday", a holiday's name, or null. */
  day_off: string | null;
  /** Null when nothing can be said yet, or before the person joined. */
  status: CsmDayStatus | null;
  /** 1, 0.5, 0, or null while still logged in. */
  days: number | null;
  minutes: number;
  in_at: Date | null;
  out_at: Date | null;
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
  const [people, holidays] = await Promise.all([
    prisma.user.findMany({
      where: userId
        ? { id: userId }
        : { AND: [CSM_STAFF, { OR: [{ is_active: true, created_at: { lt: new Date(`${dayKey(to)}T00:00:00+05:30`) } }, { attendance: { some: { day: range } } }] }] },
      select: { id: true, name: true, is_active: true, created_at: true },
      orderBy: { name: "asc" },
    }),
    prisma.publicHoliday.findMany({ where: { day: range } }),
  ]);
  const ids = people.map((p) => p.id);
  const [logins, asks, leaves] = await Promise.all([
    prisma.attendance.findMany({ where: { user_id: { in: ids }, kind: "DUTY", day: range }, orderBy: { in_at: "asc" } }),
    prisma.csmDayRequest.findMany({ where: { user_id: { in: ids }, status: "APPROVED", day: range }, orderBy: { id: "asc" } }),
    prisma.csmLeave.findMany({
      where: { user_id: { in: ids }, status: "APPROVED", from_date: { lt: to }, to_date: { gte: from } },
      select: { user_id: true, from_date: true, to_date: true, cover: { select: { name: true } } },
    }),
  ]);
  const holiday = new Map(holidays.map((h) => [dayKey(h.day), h.name]));
  const today = todayIST();
  const daily = csmDailyLogin();
  const dates: string[] = [];
  for (let d = dayKey(from); d < dayKey(to); d = addDays(d, 1)) dates.push(d);

  return people.map((u) => ({
    user_id: u.id,
    name: u.name,
    days: dates.map((day): CsmDay => {
      const day_off = holiday.get(day) ?? (new Date(`${day}T00:00:00Z`).getUTCDay() === 0 ? "Sunday" : null);
      const duty = logins.filter((a) => a.user_id === u.id && dayKey(a.day) === day);
      const own = asks.filter((r) => r.user_id === u.id && dayKey(r.day) === day);
      const leave = leaves.find((l) => l.user_id === u.id && dayKey(l.from_date) <= day && dayKey(l.to_date) >= day);
      const here = u.is_active && u.created_at < new Date(`${addDays(day, 1)}T00:00:00+05:30`);
      const status: CsmDayStatus | null = duty.length
        ? duty.every((a) => a.status === "NO_LOGOUT") ? "HALF_DAY" : "PRESENT"
        : !here ? null
        : leave && !day_off ? "ON_LEAVE"
        : day > today ? null
        : day_off ? "DAY_OFF"
        : day === today || !daily ? null
        : "NO_LOGIN";
      return {
        day,
        day_off,
        status,
        days: status === "HALF_DAY" ? 0.5 : status !== "PRESENT" ? 0 : duty.some((a) => a.status === "DONE") ? 1 : null,
        minutes: duty.reduce((s, a) => s + (a.minutes ?? 0), 0),
        in_at: duty[0]?.in_at ?? null,
        out_at: duty.some((a) => a.status === "OPEN") ? null : (duty.map((a) => a.out_at).filter((d) => d !== null).pop() ?? null),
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
    leave: count((d) => d.status === "ON_LEAVE"),
    no_login: count((d) => d.status === "NO_LOGIN"),
    away: count((d) => d.away),
    visits: days.reduce((s, d) => s + d.visits.filter((v) => v.done).length, 0),
    no_uniform: count((d) => d.no_uniform),
  };
}
