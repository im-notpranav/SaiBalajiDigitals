import { currentBranch } from "../utils/branch-scope";
import { empCode } from "../utils/emp-code";
import { prisma } from "../utils/prisma";
import { ROLE_LABEL } from "../utils/roles";
import { addDays, dayKey } from "../utils/work-allocation";
import { code } from "./attendance-daily";
import { plainNumber } from "./bio-people";
import { staffDays, type StaffDay } from "./staff-days";
import { workbook, type Cell, type Fill } from "./styled-xlsx";

/**
 * The month of everyone who punches on the machines (owner, 2026-12-31), as in SmartOffice's Monthly
 * Basic Attendance Report. Each mark is the day as services/staff-days.ts counts it. A day about
 * which nothing is known stays empty: it is neither absent nor paid, unlike in SmartOffice.
 */
export type Mark = "P" | "HD" | "OT" | "WOP" | "HP" | "WO" | "H" | "L" | "A";
const FILL: Record<Mark, Fill> = { P: "green", HD: "amber", OT: "blue", WOP: "blue", HP: "blue", WO: "grey", H: "grey", L: "purple", A: "red" };
const KEY = "P = Present   HD = Half day   OT = Night work only   A = Absent   L = On leave   WO = Sunday   H = Holiday   WOP = Worked on a Sunday   HP = Worked on a holiday   Empty = Nothing known";

interface Person {
  key: string;
  number: string;
  /** Null for a number that is nobody's yet. */
  name: string | null;
  code: string;
  job: string | null;
  office: string;
}
export interface MonthRow extends Person {
  marks: (Mark | null)[];
  /** The days with a single punch, or only the one on the way out: no way to tell how long they stayed. */
  one_punch: number[];
  present: number;
  half: number;
  absent: number;
  leave: number;
  day_off: number;
  worked_off: number;
}

const most = (counts: Map<number, number>) => [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];

const markOf = ({ status, day_off, in_at, overtime }: StaffDay): Mark | null => {
  if (day_off && (in_at || overtime.length)) return day_off === "Sunday" ? "WOP" : "HP";
  switch (status) {
    case "PRESENT": return "P";
    case "HALF_DAY": return "HD";
    case "OVERTIME": return "OT";
    case "ON_LEAVE": return "L";
    case "DAY_OFF": return day_off === "Sunday" ? "WO" : "H";
    case "ABSENT": return "A";
    default: return null;
  }
};

/** `from` up to, not including, `to`: one attendance month. */
export async function machineMonthOf(from: Date, to: Date) {
  const range = { gte: from, lt: to };
  const [machines, punches, firsts, listed, holidays, staff] = await Promise.all([
    prisma.bioMachine.findMany({ select: { id: true, name: true, branch: { select: { name: true } } } }),
    prisma.bioPunch.findMany({ where: { day: range }, select: { machine_id: true, number: true, day: true } }),
    prisma.bioPunch.groupBy({ by: ["number"], where: { day: { lt: to } } }),
    prisma.bioPerson.findMany({ select: { number: true, name: true, designation: true, user: { select: { id: true, name: true, username: true, role: true, branch: { select: { name: true } } } } } }),
    prisma.publicHoliday.findMany({ where: { day: range } }),
    staffDays(from, to, { openToday: true, csms: true }),
  ]);
  const holiday = new Map(holidays.map((h) => [dayKey(h.day), h.name]));
  const days: { day: string; off: string | null }[] = [];
  for (let d = dayKey(from); d < dayKey(to); d = addDays(d, 1)) days.push({ day: d, off: holiday.get(d) ?? (new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? "Sunday" : null) });

  const office = new Map(machines.map((m) => [m.id, m.branch?.name ?? m.name]));
  const known = new Map(listed.map((p) => [p.number, p]));
  const keyOf = (number: string) => {
    const user = known.get(number)?.user;
    return user ? `u${user.id}` : number;
  };
  const daysOf = new Map(staff.map((p) => [p.key, p.days]));
  const seen = new Map<string, { days: Set<string>; machines: Map<number, number> }>();
  for (const { machine_id, number, day } of punches) {
    const key = keyOf(plainNumber(number));
    const s = seen.get(key) ?? { days: new Set<string>(), machines: new Map<number, number>() };
    s.days.add(dayKey(day));
    s.machines.set(machine_id, (s.machines.get(machine_id) ?? 0) + 1);
    seen.set(key, s);
  }

  // A branch sees who punched on its own machines, and not the names of the others in the list.
  const numbers = new Set([...firsts.map((f) => plainNumber(f.number)), ...(currentBranch() === null ? known.keys() : [])]);
  const people = new Map<string, Person>();
  for (const number of [...numbers].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    const key = keyOf(number);
    if (people.has(key)) continue;
    const p = known.get(number);
    const machine = most(seen.get(key)?.machines ?? new Map());
    people.set(key, {
      key,
      number,
      name: p?.user?.name ?? p?.name ?? null,
      code: p?.user ? empCode(p.user.username) : number,
      job: p?.user ? (ROLE_LABEL[p.user.role] ?? p.user.role) : (p?.designation ?? null),
      office: p?.user?.branch?.name ?? (machine === undefined ? "" : office.get(machine)!),
    });
  }

  const rows: MonthRow[] = [];
  const missing: Person[] = [];
  for (const p of people.values()) {
    const s = seen.get(p.key);
    const own = daysOf.get(p.key);
    if (!s && !own?.some((d) => d.in_at)) {
      missing.push(p);
      continue;
    }
    // A number that is nobody's yet, or someone of another branch: only the punches are known.
    const marks = own ? own.map(markOf) : days.map(({ day, off }): Mark | null => (!s!.days.has(day) ? null : !off ? "P" : off === "Sunday" ? "WOP" : "HP"));
    const count = (...of: Mark[]) => marks.filter((m) => m && of.includes(m)).length;
    rows.push({
      ...p,
      marks,
      one_punch: (own ?? []).flatMap((d, i) => (d.source !== "PHONE" && (d.cut === "ONE_PUNCH" || d.cut === "NO_IN") ? [i] : [])),
      present: count("P", "WOP", "HP"),
      half: count("HD"),
      absent: count("A"),
      leave: count("L"),
      day_off: count("WO", "H"),
      worked_off: count("WOP", "HP"),
    });
  }
  const byOffice = (a: Person, b: Person) => a.office.localeCompare(b.office) || a.code.localeCompare(b.code, "en", { numeric: true });
  return { days, rows: rows.sort(byOffice), missing: missing.sort(byOffice) };
}

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
const who = (p: Person) => p.name ?? `Unknown number ${p.number}`;

/** The month as Excel, of one office or of all. */
export function machineMonthWorkbook(from: Date, { days, rows, missing }: Awaited<ReturnType<typeof machineMonthOf>>, office: string | null): Promise<Buffer> {
  const month = from.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const of = <T extends Person>(all: T[]) => (office === null ? all : all.filter((p) => p.office === office));
  const title = `${office ? `${office} - ` : ""}Machine attendance - ${month}`;
  return workbook([
    {
      name: "Attendance",
      title,
      note: KEY,
      head: ["S.No", "Name of Emp", "Code", "Designation", "Office", ...days.map((d) => `${Number(d.day.slice(8))}\n${weekday(d.day)}`), "Present", "Half days", "Absent", "On leave", "Days off", "Worked on days off", "Only one punch"],
      widths: [7, 28, 9, 20, 16, ...days.map(() => 5.5), 9, 9, 9, 9, 9, 12, 10],
      left: [1, 3, 4],
      freeze: 2,
      landscape: true,
      empty: "Nobody punched this month",
      rows: of(rows).map((r, i): Cell[] => [
        i + 1, who(r), code(r.code), r.job ?? "", r.office,
        ...r.marks.map((m): Cell => (m ? { text: m, fill: FILL[m] } : "")),
        r.present, r.half, r.absent, r.leave, r.day_off, r.worked_off, r.one_punch.length,
      ]),
    },
    {
      name: "No attendance",
      title: `${title} - no punch and no app login`,
      head: ["S.No", "Name of Emp", "Code", "Designation", "Office"],
      widths: [7, 32, 10, 24, 18],
      left: [1, 3, 4],
      empty: "Everyone has attendance",
      rows: of(missing).map((p, i): Cell[] => [i + 1, who(p), code(p.code), p.job ?? "", p.office]),
    },
  ]);
}
