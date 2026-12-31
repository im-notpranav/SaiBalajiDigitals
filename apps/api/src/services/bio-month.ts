import { currentBranch } from "../utils/branch-scope";
import { empCode } from "../utils/emp-code";
import { prisma } from "../utils/prisma";
import { ROLE_LABEL } from "../utils/roles";
import { addDays, dayKey, todayIST } from "../utils/work-allocation";
import { code } from "./attendance-daily";
import { plainNumber } from "./bio-people";
import { REPEAT_MS } from "./bio-punches";
import { workbook, type Cell, type Fill } from "./styled-xlsx";

/**
 * The month of everyone who punches on the machines (owner, 2026-12-31), as in SmartOffice's Monthly
 * Basic Attendance Report. A login in the app counts as present too. A day about which nothing is
 * known stays empty: it is neither absent nor paid, unlike in SmartOffice.
 */
export type Mark = "P" | "WOP" | "HP" | "WO" | "H" | "L" | "A";
const FILL: Record<Mark, Fill> = { P: "green", WOP: "blue", HP: "blue", WO: "grey", H: "grey", L: "purple", A: "red" };
const KEY = "P = Present   A = Absent   L = On leave   WO = Sunday   H = Holiday   WOP = Worked on a Sunday   HP = Worked on a holiday   Empty = Nothing known";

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
  /** The days with a single punch: no way to tell how long they stayed. */
  one_punch: number[];
  present: number;
  absent: number;
  leave: number;
  day_off: number;
  worked_off: number;
}

const most = (counts: Map<number, number>) => [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];

/** `from` up to, not including, `to`: the first days of two months. */
export async function machineMonthOf(from: Date, to: Date) {
  const range = { gte: from, lt: to };
  const [machines, punches, firsts, listed, holidays] = await Promise.all([
    prisma.bioMachine.findMany({ select: { id: true, name: true, branch: { select: { name: true } } } }),
    prisma.bioPunch.findMany({ where: { day: range }, select: { machine_id: true, number: true, day: true, at: true } }),
    prisma.bioPunch.groupBy({ by: ["number"], where: { day: { lt: to } }, _min: { day: true } }),
    prisma.bioPerson.findMany({ select: { number: true, name: true, designation: true, user: { select: { id: true, name: true, username: true, role: true, branch: { select: { name: true } } } } } }),
    prisma.publicHoliday.findMany({ where: { day: range } }),
  ]);
  const ids = listed.flatMap((p) => (p.user ? [p.user.id] : []));
  const [logins, leaves] = await Promise.all([
    prisma.attendance.findMany({ where: { user_id: { in: ids }, kind: "DUTY", day: range }, select: { user_id: true, day: true } }),
    prisma.leaveRecord.findMany({ where: { user_id: { in: ids }, status: "APPROVED", cancelled_at: null, from_date: { lt: to }, to_date: { gte: from } }, select: { user_id: true, from_date: true, to_date: true } }),
  ]);

  const today = todayIST();
  const holiday = new Map(holidays.map((h) => [dayKey(h.day), h.name]));
  const days: { day: string; off: string | null }[] = [];
  for (let d = dayKey(from); d < dayKey(to); d = addDays(d, 1)) days.push({ day: d, off: holiday.get(d) ?? (new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? "Sunday" : null) });

  const office = new Map(machines.map((m) => [m.id, m.branch?.name ?? m.name]));
  /** The days each machine sent anything at all. */
  const alive = new Set(punches.map((p) => `${p.machine_id} ${dayKey(p.day)}`));
  const known = new Map(listed.map((p) => [p.number, p]));
  const keyOf = (number: string) => {
    const user = known.get(number)?.user;
    return user ? `u${user.id}` : number;
  };

  const seen = new Map<string, { days: Map<string, { first: number; last: number }>; machines: Map<number, number> }>();
  for (const { machine_id, number, day, at } of punches) {
    const key = keyOf(plainNumber(number));
    const s = seen.get(key) ?? { days: new Map(), machines: new Map() };
    const d = dayKey(day);
    const was = s.days.get(d);
    s.days.set(d, { first: Math.min(at.getTime(), was?.first ?? Infinity), last: Math.max(at.getTime(), was?.last ?? 0) });
    s.machines.set(machine_id, (s.machines.get(machine_id) ?? 0) + 1);
    seen.set(key, s);
  }
  const start = new Map<string, string>();
  for (const f of firsts) {
    const key = keyOf(plainNumber(f.number));
    const d = dayKey(f._min.day!);
    if (d < (start.get(key) ?? "9999")) start.set(key, d);
  }
  const loggedIn = new Set(logins.map((l) => `u${l.user_id} ${dayKey(l.day)}`));
  const inApp = new Set(logins.map((l) => `u${l.user_id}`));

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
    if (!s && !inApp.has(p.key)) {
      missing.push(p);
      continue;
    }
    const usual = most(s?.machines ?? new Map());
    const since = start.get(p.key);
    const away = p.key.startsWith("u") ? leaves.filter((l) => `u${l.user_id}` === p.key) : [];
    const marks = days.map(({ day, off }): Mark | null => {
      const sunday = off === "Sunday";
      if (s?.days.has(day) || loggedIn.has(`${p.key} ${day}`)) return !off ? "P" : sunday ? "WOP" : "HP";
      // Not over yet, or before their first punch ever.
      if (day >= today || !since || day < since) return null;
      if (off) return sunday ? "WO" : "H";
      if (away.some((l) => dayKey(l.from_date) <= day && dayKey(l.to_date) >= day)) return "L";
      // The machine was off, or cut off: that nobody punched says nothing about anyone.
      return usual !== undefined && alive.has(`${usual} ${day}`) ? "A" : null;
    });
    const count = (...of: Mark[]) => marks.filter((m) => m && of.includes(m)).length;
    rows.push({
      ...p,
      marks,
      one_punch: days.flatMap(({ day }, i) => {
        const d = s?.days.get(day);
        return d && day < today && d.last - d.first < REPEAT_MS ? [i] : [];
      }),
      present: count("P", "WOP", "HP"),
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
      head: ["S.No", "Name of Emp", "Code", "Designation", "Office", ...days.map((d) => `${Number(d.day.slice(8))}\n${weekday(d.day)}`), "Present", "Absent", "On leave", "Days off", "Worked on days off", "Only one punch"],
      widths: [7, 28, 9, 20, 16, ...days.map(() => 5.5), 9, 9, 9, 9, 12, 10],
      left: [1, 3, 4],
      freeze: 2,
      landscape: true,
      empty: "Nobody punched this month",
      rows: of(rows).map((r, i): Cell[] => [
        i + 1, who(r), code(r.code), r.job ?? "", r.office,
        ...r.marks.map((m): Cell => (m ? { text: m, fill: FILL[m] } : "")),
        r.present, r.absent, r.leave, r.day_off, r.worked_off, r.one_punch.length,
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
