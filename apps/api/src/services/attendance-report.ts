import { ROLE_LABEL } from "../utils/roles";
import { dayKey, todayIST } from "../utils/work-allocation";
import { clock, code, DAY_STATUS_FILL, DAY_STATUS_LABEL, overtimeCells } from "./attendance-daily";
import { fieldDays, totalsOf, type DayStatus, type FieldMonth } from "./field-days";
import { workbook, type Cell } from "./styled-xlsx";

/**
 * The monthly attendance report (owner, 2026-12-27): one row per person per date worked, and each
 * person's totals. Overtime counts here only once it is approved, for every reader, so the figures
 * are the same for all.
 */
export async function monthReport(from: Date, to: Date, userId: number | null) {
  const people = await fieldDays(from, to, { userId, openToday: true });
  const rows = people.flatMap(({ days, ...person }) =>
    days.filter((d) => d.in_at || d.overtime.length).map(({ status: _, ...d }) => ({ ...person, ...d })),
  );
  return {
    rows: rows.sort((a, b) => a.name.localeCompare(b.name) || a.user_id - b.user_id || a.day.localeCompare(b.day)),
    totals: people.map(totalsOf).sort((a, b) => a.name.localeCompare(b.name) || a.user_id - b.user_id),
  };
}

const monthName = (from: Date) => from.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
const MARK: Record<DayStatus, string> = { PRESENT: "P", HALF_DAY: "HD", ABSENT: "A", ON_LEAVE: "L", DAY_OFF: "OFF", OVERTIME: "OT" };
const KEY = "P = Present   HD = Half day (no logout)   A = Absent   L = On leave   OFF = Sunday or holiday   OT = Overtime only";

/** Everyone's month (owner, 2026-12-28): one row per person, one column per date; overtime hours on a second sheet. */
function registerWorkbook(month: string, people: FieldMonth[]) {
  const dates = people[0]?.days ?? [];
  const who = (p: FieldMonth, i: number): Cell[] => [i + 1, p.name, code(p.emp_code), ROLE_LABEL[p.role] ?? p.role];
  const head = ["S.No", "Name of Emp", "Code", "Role", ...dates.map((d) => `${Number(d.day.slice(8))}\n${weekday(d.day)}`)];
  const widths = [7, 28, 9, 10, ...dates.map(() => 5.5)];
  const shared = { left: [1], empty: "No field staff", freeze: 2, landscape: true };
  return workbook([
    {
      ...shared,
      name: "Attendance",
      title: `Attendance - ${month}`,
      note: KEY,
      head: [...head, "Present", "Half days", "Absent", "On leave", "Days off", "Days worked", "Overtime days", "Overtime hours"],
      widths: [...widths, 9, 9, 9, 9, 9, 9, 10, 10],
      rows: people.map((p, i) => {
        const t = totalsOf(p);
        return [
          ...who(p, i),
          ...p.days.map((d): Cell => (d.status ? { text: MARK[d.status], fill: DAY_STATUS_FILL[d.status] } : "")),
          t.full_days, t.half_days, t.absent, t.leave, t.day_off, t.days, t.overtime_days, { min: t.overtime_minutes },
        ];
      }),
    },
    {
      ...shared,
      name: "Overtime hours",
      title: `Approved overtime hours - ${month}`,
      head: [...head, "Total"],
      widths: [...widths, 10],
      rows: people.map((p, i) => [...who(p, i), ...p.days.map((d): Cell => (d.overtime_minutes ? { min: d.overtime_minutes } : "")), { min: totalsOf(p).overtime_minutes }]),
    },
  ]);
}

/** One person's month (owner, 2026-12-28): every date, with the times and the totals. */
function personWorkbook(month: string, p: FieldMonth) {
  const t = totalsOf(p);
  return workbook([
    {
      name: "Attendance",
      title: `${p.name}${p.emp_code ? ` (${p.emp_code})` : ""} - ${ROLE_LABEL[p.role] ?? p.role} - Attendance ${month}`,
      note: `Present ${t.full_days}   Half days ${t.half_days}   Absent ${t.absent}   On leave ${t.leave}   Days off ${t.day_off}   Overtime days ${t.overtime_days}   Days worked ${t.days}`,
      head: ["Date", "Day", "Status", "Login", "Logout", "Duty hours", "Overtime in", "Overtime out", "Overtime hours", "Holiday"],
      widths: [13, 8, 13, 13, 16, 12, 22, 22, 15, 20],
      left: [9],
      empty: "",
      landscape: true,
      rows: [
        ...p.days.map((d): Cell[] => [
          d.day.split("-").reverse().join("-"),
          weekday(d.day),
          d.status ? { text: DAY_STATUS_LABEL[d.status], fill: DAY_STATUS_FILL[d.status] } : "",
          clock(d.in_at, d.day),
          d.status === "HALF_DAY" ? "No logout" : clock(d.out_at, d.day),
          d.minutes ? { min: d.minutes } : "",
          ...overtimeCells(d),
          d.day_off ?? "",
        ]),
        ["Total", "", "", "", "", { min: t.minutes }, "", "", { min: t.overtime_minutes }, ""],
      ],
    },
  ]);
}

/** The month's Excel file: one person's, or everyone's register. Null when there is no such field person. */
export async function monthWorkbook(from: Date, to: Date, userId: number | null) {
  const people = await fieldDays(from, to, { userId, openToday: true });
  const month = monthName(from);
  if (!userId) return { name: `Attendance All Staff ${month}.xlsx`, file: await registerWorkbook(month, people) };
  if (!people[0]) return null;
  return { name: `Attendance ${people[0].name} ${month}.xlsx`, file: await personWorkbook(month, people[0]) };
}

export const isFutureMonth = (from: Date) => dayKey(from) > todayIST();
