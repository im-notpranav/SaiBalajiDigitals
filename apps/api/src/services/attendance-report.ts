import { ROLE_LABEL } from "../utils/roles";
import { attendanceMonth, monthSpan } from "../utils/attendance-month";
import { todayIST } from "../utils/work-allocation";
import { code, DAY_STATUS_FILL, DAY_STATUS_LABEL, lateCell, loginCell, logoutCell, overtimeCells } from "./attendance-daily";
import { staffDays, totalsOf, type DayStatus, type StaffMonth } from "./staff-days";
import { workbook, type Cell } from "./styled-xlsx";

/** Everyone's days, or those of one person by their key (services/staff-days.ts). */
export const peopleOf = async (from: Date, to: Date, who: string | null, csms: boolean) => {
  const userIds = who?.startsWith("u") ? [Number(who.slice(1))] : undefined;
  const people = await staffDays(from, to, { userIds, openToday: true, csms });
  return who ? people.filter((p) => p.key === who) : people;
};

/**
 * The monthly attendance report (owner, 2026-12-27): one row per person per date worked, and each
 * person's totals. Overtime counts here only once it is approved, for every reader, so the figures
 * are the same for all. `calendar` is every date of the person, for the register on the page.
 */
export async function monthReport(from: Date, to: Date, who: string | null, csms: boolean) {
  const people = await peopleOf(from, to, who, csms);
  const rows = people.flatMap(({ days, ...person }) =>
    days.filter((d) => d.in_at || d.out_at || d.overtime.length).map(({ status: _, ...d }) => ({ ...person, ...d })),
  );
  return {
    rows: rows.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key) || a.day.localeCompare(b.day)),
    totals: people.map((p) => ({ ...totalsOf(p), calendar: p.days })).sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key)),
  };
}

const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
const MARK: Record<DayStatus, string> = { PRESENT: "P", HALF_DAY: "HD", ABSENT: "A", ON_LEAVE: "L", DAY_OFF: "OFF", OVERTIME: "OT" };
const KEY = "P = Present   HD = Half day   A = Absent   L = On leave   OFF = Sunday or holiday   OT = Overtime only";

/** Everyone's month (owner, 2026-12-28): one row per person, one column per date; overtime hours on a second sheet. */
function registerWorkbook(month: string, people: StaffMonth[]) {
  const dates = people[0]?.days ?? [];
  const who = (p: StaffMonth, i: number): Cell[] => [i + 1, p.name, code(p.emp_code), ROLE_LABEL[p.role] ?? p.role];
  const head = ["S.No", "Name of Emp", "Code", "Role", ...dates.map((d) => `${Number(d.day.slice(8))}\n${weekday(d.day)}`)];
  const widths = [7, 28, 9, 18, ...dates.map(() => 5.5)];
  const shared = { left: [1], empty: "Nobody", freeze: 2, landscape: true };
  return workbook([
    {
      ...shared,
      name: "Attendance",
      title: `Attendance - ${month}`,
      note: KEY,
      head: [...head, "Present", "Half days", "Absent", "On leave", "Days off", "Days worked", "Late or left early", "Overtime days", "Overtime hours"],
      widths: [...widths, 9, 9, 9, 9, 9, 9, 10, 10, 10],
      rows: people.map((p, i) => {
        const t = totalsOf(p);
        return [
          ...who(p, i),
          ...p.days.map((d): Cell => (d.status ? { text: MARK[d.status], fill: DAY_STATUS_FILL[d.status] } : "")),
          t.full_days, t.half_days, t.absent, t.leave, t.day_off, t.days, t.lates, t.overtime_days, { min: t.overtime_minutes },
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
function personWorkbook(month: string, p: StaffMonth) {
  const t = totalsOf(p);
  return workbook([
    {
      name: "Attendance",
      title: `${p.name} (${p.emp_code}) - ${ROLE_LABEL[p.role] ?? p.role} - Attendance ${month}`,
      note: `Present ${t.full_days}   Half days ${t.half_days}   Absent ${t.absent}   On leave ${t.leave}   Days off ${t.day_off}   Late or left early ${t.lates}   Overtime days ${t.overtime_days}   Days worked ${t.days}`,
      head: ["Date", "Day", "Status", "Login", "Logout", "Duty hours", "Overtime in", "Overtime out", "Overtime hours", "Holiday", "Late"],
      widths: [13, 8, 13, 13, 16, 12, 22, 22, 15, 20, 26],
      left: [9, 10],
      empty: "",
      landscape: true,
      rows: [
        ...p.days.map((d): Cell[] => [
          d.day.split("-").reverse().join("-"),
          weekday(d.day),
          d.status ? { text: DAY_STATUS_LABEL[d.status], fill: DAY_STATUS_FILL[d.status] } : "",
          loginCell(d),
          logoutCell(d),
          d.minutes ? { min: d.minutes } : "",
          ...overtimeCells(d),
          d.day_off ?? "",
          lateCell(d),
        ]),
        ["Total", "", "", "", "", { min: t.minutes }, "", "", { min: t.overtime_minutes }, "", ""],
      ],
    },
  ]);
}

/** The month's Excel file: one person's, or everyone's register. Null when there is no such person. */
export async function monthWorkbook(key: string, who: string | null, csms: boolean) {
  const { from, to } = monthSpan(key);
  const people = await peopleOf(from, to, who, csms);
  const month = monthName(key);
  if (!who) return { name: `Attendance All Staff ${month}.xlsx`, file: await registerWorkbook(month, people) };
  if (!people[0]) return null;
  return { name: `Attendance ${people[0].name} ${month}.xlsx`, file: await personWorkbook(month, people[0]) };
}

export const isFutureMonth = (month: string) => month > attendanceMonth(todayIST());
