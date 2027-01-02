import { ATTENDANCE_GROUPS, type AttendanceGroup } from "../utils/attendance-groups";
import { ordinal } from "../utils/attendance-month";
import { prisma } from "../utils/prisma";
import { ROLE_LABEL } from "../utils/roles";
import { addDays, formatMinutes, parseDay, todayIST } from "../utils/work-allocation";
import { dayOffName } from "./overtime";
import { staffDays, type DayStatus, type StaffDay } from "./staff-days";
import { workbook, type Cell, type Fill } from "./styled-xlsx";

/**
 * One day's attendance of everyone, the Absent Detail sheet Cost Control sends out, and the full
 * day report (owner, 2026-12-28; office staff since 2027-01-01). Nobody types it in: no punch and no
 * login that day is Absent, approved leave is On leave, and Sundays and public holidays make nobody
 * absent.
 */
export const DAY_STATUS_LABEL: Record<DayStatus, string> = {
  PRESENT: "Present",
  HALF_DAY: "Half day",
  ABSENT: "Absent",
  ON_LEAVE: "On leave",
  DAY_OFF: "Day off",
  OVERTIME: "Overtime",
};
/** The same colours as the calendar on screen. */
export const DAY_STATUS_FILL: Record<DayStatus, Fill> = {
  PRESENT: "green",
  HALF_DAY: "amber",
  ABSENT: "red",
  ON_LEAVE: "purple",
  DAY_OFF: "grey",
  OVERTIME: "blue",
};

/**
 * The five blocks of the day's report (owner, 2027-01-02). Someone may be in more than one of them:
 * who came late is present too.
 */
export const DAY_BLOCKS = { PRESENT: "Present", ABSENT: "Absent", LATE: "Late", NO_IN: "Login Missing", NO_OUT: "Logout Missing" } as const;
export type DayBlock = keyof typeof DAY_BLOCKS;
const BLOCK_FILL: Record<DayBlock, Fill> = { PRESENT: "green", ABSENT: "red", LATE: "amber", NO_IN: "purple", NO_OUT: "blue" };
const blocksOf = (d: StaffDay): DayBlock[] => [
  ...(d.status === "ABSENT" ? (["ABSENT"] as const) : d.in_at || d.out_at || d.status === "PRESENT" || d.status === "HALF_DAY" ? (["PRESENT"] as const) : []),
  ...(d.late ? (["LATE"] as const) : []),
  ...(d.cut === "NO_IN" ? (["NO_IN"] as const) : []),
  ...(d.cut === "ONE_PUNCH" ? (["NO_OUT"] as const) : []),
];

async function rowsOf(day: string, csms: boolean) {
  const people = await staffDays(parseDay(day), parseDay(addDays(day, 1)), { csms });
  const rows = people.flatMap(({ days: [d], ...person }) => (d.status ? [{ ...person, ...d, status: d.status, blocks: blocksOf(d) }] : []));
  return { day_off: people[0]?.days[0].day_off ?? null, rows };
}

/** The last day before this one that the office worked. */
async function workingDayBefore(day: string): Promise<string> {
  for (let n = 1; n < 15; n++) if (!(await dayOffName(prisma, addDays(day, -n)))) return addDays(day, -n);
  return addDays(day, -1);
}

/**
 * `no_out` are the people without a logout. This morning nobody has left yet, so today's report has
 * those of the working day before; the report of a day that is over has its own.
 */
export async function dailyReport(day: string, csms: boolean) {
  const own = await rowsOf(day, csms);
  const from = day === todayIST() ? await workingDayBefore(day) : day;
  const { rows } = from === day ? own : await rowsOf(from, csms);
  return { ...own, no_out: { day: from, rows: rows.filter((r) => r.blocks.includes("NO_OUT")) } };
}
type Daily = Awaited<ReturnType<typeof dailyReport>>;
/** The people of one group, or everyone. */
export const ofGroup = (d: Daily, group: AttendanceGroup | null): Daily =>
  group ? { ...d, rows: d.rows.filter((r) => r.group === group), no_out: { ...d.no_out, rows: d.no_out.rows.filter((r) => r.group === group) } } : d;

export const clock = (iso: string | null, day: string) => {
  if (!iso) return "";
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
  return at.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) > day ? `${time} (+1)` : time;
};
/** Codes such as 106 are numbers in the sheet; "007" or "A12" stay as written. */
export const code = (c: string): Cell => (/^[1-9]\d{0,8}$/.test(c) ? Number(c) : c);
/** Overtime in, out and hours. Two on one day share the cells. */
export const overtimeCells = (d: Pick<StaffDay, "day" | "overtime" | "overtime_minutes">): Cell[] => [
  d.overtime.map((o) => clock(o.in_at, d.day)).join(" / "),
  d.overtime.map((o) => (o.out_at ? clock(o.out_at, d.day) : "No logout")).join(" / "),
  d.overtime_minutes ? { min: d.overtime_minutes } : "",
];
/** The time in. Without one the first punch was the one on the way out. */
export const loginCell = (d: Pick<StaffDay, "day" | "in_at" | "cut">) => (d.cut === "NO_IN" ? "No punch in" : clock(d.in_at, d.day));
/** The time out. A half day without one has a single punch, or was never logged out of. */
export const logoutCell = (d: Pick<StaffDay, "day" | "status" | "out_at" | "source">) =>
  d.status === "HALF_DAY" && !d.out_at ? (d.source === "MACHINE" ? "No punch out" : "No logout") : clock(d.out_at, d.day);
/** Late, left early, whether the Admin permitted it, and the one of the month that makes the day absent. */
export const lateCell = (d: Pick<StaffDay, "late" | "early" | "cut" | "late_permit" | "early_permit" | "late_no">) =>
  [
    d.late && (d.late_permit === "GIVEN" ? "Late, permitted" : "Late"),
    // "Left before 4 pm" says it already.
    d.early && (d.early_permit === "GIVEN" ? "Left early, permitted" : d.cut !== "LEFT_EARLY" && "Left early"),
    d.cut === "LEFT_EARLY" && "Left before 4 pm",
    d.cut === "LATES" && d.late_no && `${ordinal(d.late_no)} in the month`,
  ].filter(Boolean).join(", ");
const dmy = (day: string) => day.split("-").reverse().join("-");

/** Sheet 1 is the owner's Absent Detail; sheet 2 is everyone, with login and logout. */
export function dailyWorkbook(day: string, { day_off, rows }: Daily): Promise<Buffer> {
  const away = rows.filter((r) => r.status === "ABSENT" || r.status === "ON_LEAVE");
  return workbook([
    {
      name: "Absent Detail",
      title: `${dmy(day)} - Absent Detail`,
      head: ["S.No", "Name of Emp", "Code", "Status"],
      widths: [8, 32, 12, 14],
      left: [1],
      rows: away.map((r, i) => [i + 1, r.name, code(r.emp_code), DAY_STATUS_LABEL[r.status]]),
      empty: day_off ? `Day off (${day_off})` : "Nobody was absent",
    },
    {
      name: "All staff",
      title: `${dmy(day)} - Attendance${day_off ? ` (${day_off})` : ""}`,
      head: ["S.No", "Name of Emp", "Code", "Role", "Status", "Login", "Logout", "Hours", "Late"],
      widths: [8, 32, 12, 18, 14, 14, 16, 12, 26],
      left: [1],
      rows: rows.map((r, i) => [
        i + 1,
        r.name,
        code(r.emp_code),
        ROLE_LABEL[r.role] ?? r.role,
        DAY_STATUS_LABEL[r.status],
        loginCell(r),
        logoutCell(r),
        r.minutes ? formatMinutes(r.minutes) : "",
        lateCell(r),
      ]),
      empty: "Nobody",
    },
  ]);
}

/** The five blocks under each other, for one group or everyone. */
export function dayBlocksWorkbook(day: string, d: Daily, group: AttendanceGroup | null): Promise<Buffer> {
  const order = Object.keys(ATTENDANCE_GROUPS);
  const blocks = (Object.keys(DAY_BLOCKS) as DayBlock[]).map((key) => ({
    key,
    rows: [...(key === "NO_OUT" ? d.no_out.rows : d.rows.filter((r) => r.blocks.includes(key)))].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name)),
  }));
  const name = (key: DayBlock) => (key === "NO_OUT" && d.no_out.day !== day ? `${DAY_BLOCKS[key]} On ${dmy(d.no_out.day)}` : DAY_BLOCKS[key]);
  return workbook([
    {
      name: "Attendance",
      title: `${dmy(day)} - Attendance${group ? ` - ${ATTENDANCE_GROUPS[group]}` : ""}${d.day_off ? ` (${d.day_off})` : ""}`,
      note: blocks.map((b) => `${DAY_BLOCKS[b.key]} ${b.rows.length}`).join("   "),
      head: ["S.No", "Name of Emp", "Code", "Group", "Login", "Logout", "Late"],
      widths: [8, 34, 12, 26, 14, 16, 30],
      left: [1, 3],
      rows: blocks.flatMap((b): Cell[][] => {
        const fill = (text: string): Cell => ({ text, fill: BLOCK_FILL[b.key] });
        return [
          [fill(""), fill(`${name(b.key)} (${b.rows.length})`), ...Array.from({ length: 5 }, () => fill(""))],
          ...(b.rows.length ? b.rows.map((r, i): Cell[] => [i + 1, r.name, code(r.emp_code), ATTENDANCE_GROUPS[r.group], loginCell(r), logoutCell(r), lateCell(r)]) : [["", "Nobody", "", "", "", "", ""]]),
        ];
      }),
      empty: "Nobody",
    },
  ]);
}

/** The full day report: everyone, with overtime, and the day's counts on top. */
export function dayReportWorkbook(day: string, { day_off, rows }: Daily): Promise<Buffer> {
  const count = (s: DayStatus) => rows.filter((r) => r.status === s).length;
  const counts = (["PRESENT", "HALF_DAY", "ABSENT", "ON_LEAVE", "DAY_OFF"] as const).map((s) => `${DAY_STATUS_LABEL[s]} ${count(s)}`);
  // Someone who was present may have done overtime as well.
  counts.push(`Late or left early ${rows.filter((r) => r.late || r.early).length}`);
  counts.push(`Overtime ${rows.filter((r) => r.overtime.length).length}`);
  return workbook([
    {
      name: "Day report",
      title: `${dmy(day)} - Attendance of all staff${day_off ? ` (${day_off})` : ""}`,
      note: counts.join("   "),
      head: ["S.No", "Name of Emp", "Code", "Role", "Status", "Login", "Logout", "Duty hours", "Overtime in", "Overtime out", "Overtime hours", "Late"],
      widths: [8, 32, 12, 18, 14, 14, 16, 12, 22, 22, 15, 26],
      left: [1],
      landscape: true,
      rows: rows.map((r, i) => [
        i + 1,
        r.name,
        code(r.emp_code),
        ROLE_LABEL[r.role] ?? r.role,
        { text: DAY_STATUS_LABEL[r.status], fill: DAY_STATUS_FILL[r.status] },
        loginCell(r),
        logoutCell(r),
        r.minutes ? { min: r.minutes } : "",
        ...overtimeCells(r),
        lateCell(r),
      ]),
      empty: "Nobody",
    },
  ]);
}
