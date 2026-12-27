import { prisma } from "../utils/prisma";
import { dayKey } from "../utils/work-allocation";

/**
 * The monthly attendance report (owner, 2026-12-27): one row per person per date with the login and
 * logout, full or half day, and overtime. Overtime counts here only once it is approved, for every
 * reader, so the figures are the same for all.
 */
export interface ReportOvertime {
  in_at: string;
  out_at: string | null;
  minutes: number;
  missed_logout: boolean;
}
export interface ReportRow {
  user_id: number;
  name: string;
  role: string;
  day: string;
  /** Sunday, a holiday's name, or null. */
  day_off: string | null;
  in_at: string | null;
  out_at: string | null;
  /** 1 = full day, 0.5 = half day (no logout), 0 = overtime only, null = still logged in. */
  days: number | null;
  minutes: number;
  overtime: ReportOvertime[];
  overtime_minutes: number;
}

export async function monthReport(from: Date, to: Date, userId: number | null) {
  const who = userId ? { user_id: userId } : {};
  const user = { select: { name: true, role: true } } as const;
  const [duty, overtime, holidays] = await Promise.all([
    prisma.attendance.findMany({ where: { ...who, kind: "DUTY", day: { gte: from, lt: to } }, include: { user }, orderBy: { in_at: "asc" } }),
    prisma.overtimeEntry.findMany({
      where: { ...who, status: "APPROVED", work_date: { gte: from, lt: to } },
      include: { user, attendance: { select: { in_at: true, out_at: true } } },
      orderBy: { start_minute: "asc" },
    }),
    prisma.publicHoliday.findMany({ where: { day: { gte: from, lt: to } } }),
  ]);
  const holiday = new Map(holidays.map((h) => [dayKey(h.day), h.name]));
  const rows = new Map<string, ReportRow>();
  const rowFor = (id: number, u: { name: string; role: string }, date: Date) => {
    const day = dayKey(date);
    const key = `${id}|${day}`;
    let r = rows.get(key);
    if (!r) {
      r = { user_id: id, ...u, day, day_off: holiday.get(day) ?? (date.getUTCDay() === 0 ? "Sunday" : null), in_at: null, out_at: null, days: 0, minutes: 0, overtime: [], overtime_minutes: 0 };
      rows.set(key, r);
    }
    return r;
  };

  for (const a of duty) {
    const r = rowFor(a.user_id, a.user, a.day);
    r.in_at ??= a.in_at.toISOString();
    // Several logins on one day: the first login, the last logout, the hours added up.
    if (a.out_at) r.out_at = a.out_at.toISOString();
    r.minutes += a.minutes ?? 0;
    // Any proper logout makes a full day; a missed one alone, a half day.
    if (a.status === "DONE") r.days = 1;
    else if (r.days !== 1) r.days = a.status === "NO_LOGOUT" ? 0.5 : r.days || null;
  }
  for (const o of overtime) {
    const r = rowFor(o.user_id, o.user, o.work_date);
    // Typed-in entries have no login: their minute line starts at 1970 in India time.
    const typed = (m: number) => new Date((m - 330) * 60_000).toISOString();
    r.overtime.push({
      in_at: o.attendance?.in_at.toISOString() ?? typed(o.start_minute),
      out_at: o.attendance ? (o.attendance.out_at?.toISOString() ?? null) : typed(o.start_minute + o.minutes),
      minutes: o.minutes,
      missed_logout: o.missed_logout,
    });
    r.overtime_minutes += o.minutes;
  }

  const list = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.user_id - b.user_id || a.day.localeCompare(b.day));
  const totals = new Map<number, { user_id: number; name: string; role: string; full_days: number; half_days: number; days: number; minutes: number; overtimes: number; overtime_minutes: number }>();
  for (const r of list) {
    const t = totals.get(r.user_id) ?? { user_id: r.user_id, name: r.name, role: r.role, full_days: 0, half_days: 0, days: 0, minutes: 0, overtimes: 0, overtime_minutes: 0 };
    if (r.days === 1) t.full_days++;
    if (r.days === 0.5) t.half_days++;
    t.days += r.days ?? 0;
    t.minutes += r.minutes;
    t.overtimes += r.overtime.length;
    t.overtime_minutes += r.overtime_minutes;
    totals.set(r.user_id, t);
  }
  return { rows: list, totals: [...totals.values()] };
}
