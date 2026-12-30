import { CSM_STAFF } from "../utils/csm-requests";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { empCode } from "../utils/emp-code";
import { FIELD_ROLES, fieldPerson } from "../utils/roles";
import { addDays, dayKey, todayIST } from "../utils/work-allocation";

/**
 * Each field person's days, worked out from logins, approved overtime, approved leave, Sundays and
 * public holidays (owner, 2026-12-28). Every attendance report, its Excel files and the calendar
 * read from here, so they always agree.
 */
export type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "ON_LEAVE" | "DAY_OFF" | "OVERTIME";

export interface DayOvertime {
  in_at: string;
  out_at: string | null;
  minutes: number;
  missed_logout: boolean;
}
export interface FieldDay {
  day: string;
  /** "Sunday", a holiday's name, or null. */
  day_off: string | null;
  /** Null when nothing can be said: a day to come, before the person joined, or after they left. */
  status: DayStatus | null;
  in_at: string | null;
  out_at: string | null;
  /** 1 = full day, 0.5 = half day (no logout), 0 = no duty, null = still logged in. */
  days: number | null;
  minutes: number;
  overtime: DayOvertime[];
  overtime_minutes: number;
}
export interface FieldMonth {
  user_id: number;
  name: string;
  /** From the username (utils/emp-code.ts). */
  emp_code: string;
  role: string;
  days: FieldDay[];
}

/** In code order as on the owner's sheet. */
const byCode = (a: FieldMonth, b: FieldMonth) =>
  a.emp_code.localeCompare(b.emp_code, "en", { numeric: true }) ||
  a.name.localeCompare(b.name);

/** Typed-in overtime has no login: its minute line starts at 1970 in India time. */
const typed = (m: number) => new Date((m - 330) * 60_000).toISOString();
const midnight = (day: string) => new Date(`${day}T00:00:00+05:30`);

/**
 * `from` up to, not including, `to`. `openToday` leaves today blank instead of absent for someone
 * who has not logged in yet, for a month in which today is not over.
 */
export async function fieldDays(from: Date, to: Date, { userId, openToday = false }: { userId?: number | null; openToday?: boolean } = {}): Promise<FieldMonth[]> {
  const range = { gte: from, lt: to };
  const worked: Prisma.UserWhereInput[] = [
    // A CSM's logins are in services/csm-days.ts.
    { attendance: { some: { kind: "DUTY", day: range } }, NOT: CSM_STAFF },
    { overtime: { some: { status: "APPROVED", work_date: range } } },
  ];
  const [people, holidays] = await Promise.all([
    prisma.user.findMany({
      // Someone in an office role who also holds a field role, or who has since left, is listed only
      // when they worked: otherwise they would be absent every day.
      where: userId
        ? { id: userId, OR: [{ role: { in: [...FIELD_ROLES] } }, { extra_roles: { hasSome: [...FIELD_ROLES] } }, ...worked] }
        : { OR: [{ is_active: true, role: { in: [...FIELD_ROLES] }, created_at: { lt: midnight(dayKey(to)) } }, ...worked] },
      select: {
        id: true,
        name: true,
        role: true,
        extra_roles: true,
        username: true,
        is_active: true,
        created_at: true,
        attendance: { where: { kind: "DUTY", day: range }, orderBy: { in_at: "asc" }, select: { day: true, status: true, in_at: true, out_at: true, minutes: true } },
        overtime: {
          where: { status: "APPROVED", work_date: range },
          orderBy: { start_minute: "asc" },
          select: { work_date: true, start_minute: true, minutes: true, missed_logout: true, attendance: { select: { in_at: true, out_at: true } } },
        },
        leaveRecords: { where: { status: "APPROVED", cancelled_at: null, from_date: { lt: to }, to_date: { gte: from } }, select: { from_date: true, to_date: true } },
      },
    }),
    prisma.publicHoliday.findMany({ where: { day: range } }),
  ]);
  const holiday = new Map(holidays.map((h) => [dayKey(h.day), h.name]));
  const today = todayIST();
  const dates: { date: Date; day: string; day_off: string | null }[] = [];
  for (let d = dayKey(from); d < dayKey(to); d = addDays(d, 1)) {
    const date = new Date(`${d}T00:00:00Z`);
    dates.push({ date, day: d, day_off: holiday.get(d) ?? (date.getUTCDay() === 0 ? "Sunday" : null) });
  }

  return people
    .map((u): FieldMonth => {
      const fieldRole = (FIELD_ROLES as readonly string[]).includes(u.role);
      const days = dates.map(({ date, day, day_off }): FieldDay => {
        const duty = u.attendance.filter((a) => dayKey(a.day) === day);
        const overtime = u.overtime
          .filter((o) => dayKey(o.work_date) === day)
          .map((o) => ({
            in_at: o.attendance?.in_at.toISOString() ?? typed(o.start_minute),
            out_at: o.attendance ? (o.attendance.out_at?.toISOString() ?? null) : typed(o.start_minute + o.minutes),
            minutes: o.minutes,
            missed_logout: o.missed_logout,
          }));
        const here = u.is_active && day <= today && u.created_at < midnight(addDays(day, 1));
        const status: DayStatus | null = duty.length
          ? duty.every((a) => a.status === "NO_LOGOUT") ? "HALF_DAY" : "PRESENT"
          : overtime.length ? "OVERTIME"
          : !here ? null
          : day_off ? "DAY_OFF"
          : u.leaveRecords.some((l) => l.from_date <= date && l.to_date >= date) ? "ON_LEAVE"
          : !fieldRole || (openToday && day === today) ? null
          : "ABSENT";
        return {
          day,
          day_off,
          status,
          in_at: duty[0]?.in_at.toISOString() ?? null,
          // Several logins on one day: the last logout, and none while one is still open.
          out_at: duty.some((a) => a.status === "OPEN") ? null : (duty.map((a) => a.out_at).filter((d) => d !== null).pop()?.toISOString() ?? null),
          // Any proper logout makes a full day; a missed one alone, a half day.
          days: status === "HALF_DAY" ? 0.5 : status !== "PRESENT" ? 0 : duty.some((a) => a.status === "DONE") ? 1 : null,
          minutes: duty.reduce((sum, a) => sum + (a.minutes ?? 0), 0),
          overtime,
          overtime_minutes: overtime.reduce((sum, o) => sum + o.minutes, 0),
        };
      });
      return { user_id: u.id, name: u.name, emp_code: empCode(u.username), role: fieldPerson(u).role ?? u.role, days };
    })
    .sort(byCode);
}

/** One person's totals over their days. Someone still logged in counts as present. */
export function totalsOf({ days, ...person }: FieldMonth) {
  const count = (s: DayStatus) => days.filter((d) => d.status === s).length;
  const add = (of: (d: FieldDay) => number) => days.reduce((sum, d) => sum + of(d), 0);
  const full_days = count("PRESENT");
  const half_days = count("HALF_DAY");
  return {
    ...person,
    full_days,
    half_days,
    days: full_days + half_days / 2,
    absent: count("ABSENT"),
    leave: count("ON_LEAVE"),
    day_off: count("DAY_OFF"),
    minutes: add((d) => d.minutes),
    overtimes: add((d) => d.overtime.length),
    overtime_days: add((d) => (d.overtime.length ? 1 : 0)),
    overtime_minutes: add((d) => d.overtime_minutes),
  };
}
