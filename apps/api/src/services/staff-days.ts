import type { Prisma } from "@prisma/client";
import { getSetting } from "../utils/app-settings";
import { officeGroup, type AttendanceGroup } from "../utils/attendance-groups";
import { attendanceMonth, monthSpan } from "../utils/attendance-month";
import { ownShift, roleShift, timingKind, type OwnTiming } from "../utils/attendance-timing";
import { acrossBranches, currentBranch, workersOf } from "../utils/branch-scope";
import { CSM_STAFF, isCsmStaff } from "../utils/csm-requests";
import { empCode } from "../utils/emp-code";
import { prisma } from "../utils/prisma";
import { istDay } from "../utils/report-range";
import { FIELD_ROLES, fieldPerson, isFieldRole, type FieldRole } from "../utils/roles";
import { addDays, dayKey, todayIST } from "../utils/work-allocation";
import { plainNumber } from "./bio-people";
import { cutLates, extraMinutes, overtimeWork, punchesByDay, workedDay, type CutReason, type DayRule, type WorkedDay } from "./day-rules";

/**
 * Everyone's days, worked out from the punches on the office machines, the logins on the phone,
 * approved overtime, approved leave, Sundays and public holidays (owner, 2026-12-28 and 2027-01-01).
 * Every attendance page, its Excel files and the calendars read from here, so they always agree.
 * What a day counts is in services/day-rules.ts, by the timing of the person or of their role.
 *
 * Someone in the office's list without a CRM account is here too, by name. Office staff are absent
 * on a working day without a punch, but only from their first punch ever, and only when the machine
 * they use was working: a day on which it sent nothing says nothing about anyone.
 */
export type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "ON_LEAVE" | "DAY_OFF" | "OVERTIME";

export interface DayOvertime {
  in_at: string;
  out_at: string | null;
  minutes: number;
  missed_logout: boolean;
}
/** Permission to come late or to leave early: waiting for the Admin, or given. */
export type Permit = "ASKED" | "GIVEN";
export interface StaffDay {
  day: string;
  /** "Sunday", a holiday's name, or null. */
  day_off: string | null;
  /** Null when nothing can be said: a day to come, before the person joined, or after they left. */
  status: DayStatus | null;
  in_at: string | null;
  out_at: string | null;
  /** 1 = full day, 0.5 = half day, 0 = no duty, null = not over yet. */
  days: number | null;
  /** Why it is a half day, or an absent day with punches (services/day-rules.ts). */
  cut: CutReason | null;
  /** Shown also on a half day, which is not one of the month's. For field staff only to know: their hours decide. */
  late: boolean;
  early: boolean;
  /** One that is given is shown, and not counted. */
  late_permit: Permit | null;
  early_permit: Permit | null;
  /** Which one of the month's late or early days it is, once it is counted. */
  late_no: number | null;
  source: WorkedDay["source"] | null;
  /** The Admin approved other times for it, or that it counts as a full day. */
  corrected: "TIMES" | "FULL_DAY" | null;
  /** Who approved that. */
  corrected_by: string | null;
  /** A correction or leave for it waits for the Admin. */
  asked: boolean;
  /** Duty that counts: for field staff at most 10 hours a day (services/duty-hours.ts). */
  minutes: number;
  /** Worked after the day's end and before 10 pm, for office staff and CSMs. Only shown, never paid. */
  extra_minutes: number;
  /** Approved. */
  overtime: DayOvertime[];
  overtime_minutes: number;
  /** Overtime that waits for the Production Manager or the Admin. */
  overtime_waiting: number;
  /** What the punches of this day make overtime, before any approval (services/overtime-punches.ts). */
  overtime_work: { in_at: string; out_at: string } | null;
  /** On the staff that day: joined, and not left. */
  employed: boolean;
}
export interface StaffMonth {
  /** "u12" for a CRM account, else the number on the machine. */
  key: string;
  /** Null for someone without a CRM account. */
  user_id: number | null;
  name: string;
  /** From the username (utils/emp-code.ts), or the number on the machine. */
  emp_code: string;
  /** A role, or the designation in the office's list. */
  role: string;
  /** What the attendance page filters by. */
  group: AttendanceGroup;
  /** The branch, or else the office of the machine they use. */
  office: string;
  /** The branch of someone without an account, from the machine they use. */
  branch_id: number | null;
  days: StaffDay[];
}
export interface StaffDaysAsk {
  /** Only these accounts. */
  userIds?: number[];
  /** Leaves today blank instead of absent for someone not in yet, for a month in which today is not over. */
  openToday?: boolean;
  /** CSMs are for the Admin and Cost Control only (owner, 2026-12-30). */
  csms: boolean;
  /** Everyone payroll pays, and no one else: also those of whom nothing is known, and no one without an account. */
  payroll?: boolean;
}

/**
 * Who payroll covers in a stretch of days: all staff but client logins, those taken off payroll, and
 * a Super Admin nobody put on it. Someone who left is there while the stretch holds days of theirs.
 */
const onPayroll = (range: { gte: Date; lt: Date }, punched: number[]): Prisma.UserWhereInput => ({
  role: { not: "CLIENT" },
  deleted_at: null,
  NOT: [{ payProfile: { on_payroll: false } }, { is_super_admin: true, payProfile: null }],
  OR: [
    { is_active: true, OR: [{ payProfile: null }, { payProfile: { left_on: null } }] },
    { payProfile: { left_on: { gte: range.gte } } },
    { attendance: { some: { day: range } } },
    { id: { in: punched } },
  ],
});

/** In code order as on the owner's sheet. */
const byCode = (a: StaffMonth, b: StaffMonth) => a.emp_code.localeCompare(b.emp_code, "en", { numeric: true }) || a.name.localeCompare(b.name);

/** Typed-in overtime has no login: its minute line starts at 1970 in India time. */
const typed = (m: number) => new Date((m - 330) * 60_000).toISOString();
const midnight = (day: string) => new Date(`${day}T00:00:00+05:30`);

/** The machines' side: who each number is, since when it punches, and on which machine mostly. */
async function machineSide(from: Date, to: Date) {
  // A person may punch at another branch's machine, so a branch's own machines are not enough.
  return acrossBranches(async () => {
    const [machines, listed, counts, punches] = await Promise.all([
      prisma.bioMachine.findMany({ select: { id: true, name: true, branch_id: true, branch: { select: { name: true } } } }),
      prisma.bioPerson.findMany({ select: { number: true, name: true, designation: true, user_id: true } }),
      prisma.bioPunch.groupBy({ by: ["machine_id", "number"], where: { day: { lt: to } }, _count: { _all: true }, _min: { day: true } }),
      // A day more on both sides, for work past midnight.
      prisma.bioPunch.findMany({ where: { day: { gte: new Date(addDays(dayKey(from), -1)), lte: to } }, select: { machine_id: true, number: true, at: true, day: true } }),
    ]);
    const owner = new Map(listed.map((p) => [p.number, p]));
    /** Someone with two numbers is still one person. */
    const keyOf = (sent: string) => {
      const number = plainNumber(sent);
      const p = owner.get(number);
      return p?.user_id ? `u${p.user_id}` : p?.name ? number : null;
    };
    const since = new Map<string, string>();
    const used = new Map<string, Map<number, number>>();
    for (const c of counts) {
      const key = keyOf(c.number);
      if (!key) continue;
      const day = dayKey(c._min.day!);
      if (day < (since.get(key) ?? "9999")) since.set(key, day);
      const on = used.get(key) ?? new Map<number, number>();
      on.set(c.machine_id, (on.get(c.machine_id) ?? 0) + c._count._all);
      used.set(key, on);
    }
    const byId = new Map(machines.map((m) => [m.id, m]));
    const usual = new Map([...used].map(([key, on]) => [key, byId.get([...on].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0])!]));
    const times = new Map<string, Date[]>();
    for (const p of punches) {
      const key = keyOf(p.number);
      if (key) times.set(key, [...(times.get(key) ?? []), p.at]);
    }
    return {
      since,
      usual,
      times,
      /** The days each machine sent anything at all. */
      alive: new Set(punches.map((p) => `${p.machine_id} ${dayKey(p.day)}`)),
      unaccounted: listed.filter((p) => !p.user_id && p.name && since.has(p.number)),
    };
  });
}

/** `from` up to, not including, `to`. */
export async function staffDays(from: Date, to: Date, { userIds, openToday = false, csms, payroll = false }: StaffDaysAsk): Promise<StaffMonth[]> {
  // Which late of a month a day is, is known only from the month's beginning.
  const start = monthSpan(attendanceMonth(dayKey(from))).from;
  const range = { gte: start, lt: to };
  const shown = { gte: from, lt: to };
  const branch = currentBranch();
  const machine = await machineSide(start, to);
  const punchers = [...machine.since.keys()].flatMap((k) => (k.startsWith("u") ? [Number(k.slice(1))] : []));
  const field = { role: { in: [...FIELD_ROLES] } } satisfies Prisma.UserWhereInput;
  const punchedNow = () => punchers.filter((id) => machine.times.get(`u${id}`)?.some((t) => t >= midnight(dayKey(from)) && t < midnight(dayKey(to))));
  const known: Prisma.UserWhereInput[] = [
    { id: { in: punchers }, is_active: true },
    { attendance: { some: { kind: "DUTY", day: shown } } },
    { overtime: { some: { status: "APPROVED", work_date: shown } } },
    { attendanceRequests: { some: { status: "APPROVED", day: { lt: to }, to_day: { gte: from } } } },
  ];
  const [timings, people, holidays, requests, unaccountedOvertime] = await Promise.all([
    getSetting("attendance_timing"),
    prisma.user.findMany({
      // Field staff are always listed. Others, and anyone who has left, only when something is known
      // of them: otherwise they would be absent every day.
      where: payroll ? { AND: [onPayroll(shown, punchedNow()), userIds ? { id: { in: userIds } } : {}] } : {
        role: { not: "CLIENT" },
        ...(userIds && { id: { in: userIds } }),
        AND: [
          userIds
            ? { OR: [field, { extra_roles: { hasSome: [...FIELD_ROLES] } }, ...(csms ? [CSM_STAFF] : []), ...known] }
            : { OR: [{ ...field, is_active: true, created_at: { lt: midnight(dayKey(to)) } }, ...known] },
          // Head office staff are not for a branch to see. (Prisma ignores an empty condition in an OR.)
          ...(branch === null ? [] : [{ OR: [field, workersOf(branch)] }]),
          ...(csms ? [] : [{ NOT: CSM_STAFF }]),
        ],
      },
      select: {
        id: true,
        name: true,
        role: true,
        extra_roles: true,
        username: true,
        is_active: true,
        created_at: true,
        branch_id: true,
        ownTimings: { select: { from_day: true, shift_in: true, shift_out: true } },
        branch: { select: { name: true } },
        payProfile: { select: { joined_on: true, left_on: true } },
        attendance: { where: { day: range }, orderBy: { in_at: "asc" }, select: { kind: true, day: true, status: true, in_at: true, out_at: true, minutes: true } },
        overtime: {
          where: { status: { in: ["PENDING", "APPROVED"] }, work_date: range },
          orderBy: { start_minute: "asc" },
          select: { status: true, from_punches: true, work_date: true, start_minute: true, minutes: true, missed_logout: true, attendance: { select: { in_at: true, out_at: true } } },
        },
        leaveRecords: { where: { status: "APPROVED", cancelled_at: null, from_date: { lt: to }, to_date: { gte: start } }, select: { from_date: true, to_date: true } },
        csmLeaves: { where: { status: "APPROVED", from_date: { lt: to }, to_date: { gte: start } }, select: { from_date: true, to_date: true } },
        csmDayRequests: { where: { status: "APPROVED", kind: "VISIT", day: range }, select: { day: true } },
      },
    }),
    prisma.publicHoliday.findMany({ where: { day: range } }),
    // Whose they are is settled below, so a branch need not be able to open them.
    acrossBranches(() =>
      prisma.attendanceRequest.findMany({
        where: { status: { in: ["PENDING", "APPROVED"] }, day: { lt: to }, to_day: { gte: start }, ...(userIds && { user_id: { in: userIds } }) },
        orderBy: { id: "asc" },
        select: { user_id: true, number: true, kind: true, status: true, day: true, to_day: true, in_at: true, out_at: true, decider: { select: { name: true } } },
      }),
    ),
    userIds || payroll ? [] : acrossBranches(() =>
      prisma.overtimeEntry.findMany({
        where: { number: { not: null }, status: { in: ["PENDING", "APPROVED"] }, work_date: range },
        orderBy: { start_minute: "asc" },
        select: { number: true, status: true, from_punches: true, work_date: true, start_minute: true, minutes: true, missed_logout: true, attendance: { select: { in_at: true, out_at: true } } },
      }),
    ),
  ]);
  const holiday = new Map(holidays.map((h) => [dayKey(h.day), h.name]));
  const today = todayIST();
  const now = Date.now();
  const dates: { day: string; day_off: string | null }[] = [];
  for (let d = dayKey(start); d < dayKey(to); d = addDays(d, 1)) dates.push({ day: d, day_off: holiday.get(d) ?? (new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? "Sunday" : null) });

  /** The parts of a person that the days are worked out from. */
  interface Source {
    key: string;
    group: DayRule;
    /** For the timing of the role. */
    role?: string;
    /** Their own timings, each from its day on, which win. */
    own?: OwnTiming[];
    /** On the staff that day. */
    here: (day: string) => boolean;
    /** The first day they could log in on the phone. */
    account: string;
    attendance: (typeof people)[number]["attendance"];
    overtime: (typeof people)[number]["overtime"];
    leaves: { from_date: Date; to_date: Date }[];
    visits: Set<string>;
  }
  const requestsOf = (key: string) => requests.filter((r) => (r.user_id ? `u${r.user_id}` : r.number) === key);
  const daysOf = (p: Source): StaffDay[] => {
    const own = requestsOf(p.key);
    const covers = (r: (typeof own)[number], day: string) => dayKey(r.day) <= day && dayKey(r.to_day) >= day;
    const correction = (day: string) => own.filter((r) => r.status === "APPROVED" && (r.kind === "TIMES" || r.kind === "FULL_DAY") && covers(r, day)).pop();
    const permit = (kind: "LATE" | "EARLY", day: string): Permit | null => {
      const asked = own.filter((r) => r.kind === kind && covers(r, day));
      return asked.some((r) => r.status === "APPROVED") ? "GIVEN" : asked.length ? "ASKED" : null;
    };
    const shiftOn = (rule: DayRule, day: string) => ownShift(p.own ?? [], day) ?? roleShift(timings, timingKind(rule, p.role), day);
    const logins = p.attendance.map((a) => ({ ...a, day: dayKey(a.day) }));
    const punches = punchesByDay(machine.times.get(p.key) ?? [], logins);
    const since = machine.since.get(p.key);
    const usual = machine.usual.get(p.key);
    const firstShown = dayKey(from);
    let month = "";
    let lates: (WorkedDay | null)[] = [];
    const worked = dates.map(({ day, day_off }) => {
      const duty = logins.filter((a) => a.kind === "DUTY" && a.day === day);
      const right = correction(day);
      // Duty on the phone is work in the field, also for an office person who holds a field role.
      const rule = p.group === "OFFICE" && duty.length ? "FIELD" : p.group;
      const w = workedDay({
        rule,
        shift: shiftOn(rule, day),
        day,
        day_off: !!day_off,
        punches: punches.get(day) ?? [],
        logins: duty,
        visit: p.visits.has(day),
        overtime: logins.some((a) => a.kind === "OVERTIME" && a.day === day),
        fixed: right?.in_at && right.out_at ? { in_at: right.in_at, out_at: right.out_at } : undefined,
        permits: { late: permit("LATE", day) === "GIVEN", early: permit("EARLY", day) === "GIVEN" },
        now,
      });
      if (attendanceMonth(day) !== month) {
        cutLates(p.group, month, lates);
        month = attendanceMonth(day);
        lates = [];
      }
      // A day in the field goes by its hours, so a late start there is not one of the month's.
      lates.push(rule === "FIELD" ? null : w);
      return w;
    });
    cutLates(p.group, month, lates);

    return dates.flatMap(({ day, day_off }, i): StaffDay[] => {
      if (day < firstShown) return [];
      const w = worked[i] ?? null;
      const right = correction(day);
      const corrected = right?.kind === "TIMES" ? "TIMES" : right ? "FULL_DAY" : null;
      // Taken last, so a late day that is excused still counts as one of the month's.
      // A night's work stays overtime, and the day itself can still be made to count.
      const full = corrected === "FULL_DAY" && !day_off;
      if (full && w) [w.days, w.cut] = [1, null];
      const ots = p.overtime.filter((o) => dayKey(o.work_date) === day);
      const overtime = ots
        .filter((o) => o.status === "APPROVED")
        .map((o) => ({
          in_at: o.attendance?.in_at.toISOString() ?? typed(o.start_minute),
          out_at: o.attendance ? (o.attendance.out_at?.toISOString() ?? null) : typed(o.start_minute + o.minutes),
          minutes: o.minutes,
          missed_logout: o.missed_logout,
        }));
      /** Whether a day without a punch means anything: field staff could log in on the phone. */
      const counted = (p.group === "FIELD" && p.account <= day) || (!!since && since <= day && !!usual && machine.alive.has(`${usual.id} ${day}`));
      const status: DayStatus | null =
        full ? "PRESENT"
        : w?.kind === "DUTY" ? (w.cut === "LATES" && !w.days ? "ABSENT" : w.days === 0.5 ? "HALF_DAY" : "PRESENT")
        : overtime.length || w?.kind === "NIGHT" ? "OVERTIME"
        : day > today || !p.here(day) ? null
        : day_off ? "DAY_OFF"
        : p.leaves.some((l) => dayKey(l.from_date) <= day && dayKey(l.to_date) >= day) || own.some((r) => r.kind === "LEAVE" && r.status === "APPROVED" && covers(r, day)) ? "ON_LEAVE"
        : !counted || (openToday && day === today) ? null
        : "ABSENT";
      const extra = overtimeWork(w, day, now);
      return [{
        day,
        day_off,
        status,
        in_at: w?.in_at?.toISOString() ?? null,
        out_at: w?.out_at?.toISOString() ?? null,
        days: w ? w.days : full ? 1 : 0,
        cut: w?.cut ?? null,
        late: w?.late ?? false,
        early: w?.early ?? false,
        late_permit: permit("LATE", day),
        early_permit: permit("EARLY", day),
        late_no: w?.late_no ?? null,
        source: w?.source ?? (full ? "REQUEST" : null),
        corrected,
        corrected_by: right?.decider?.name ?? null,
        asked: own.some((r) => r.status === "PENDING" && r.kind !== "LATE" && r.kind !== "EARLY" && covers(r, day)),
        minutes: w?.minutes ?? 0,
        extra_minutes: extraMinutes(p.group, w, day, shiftOn(p.group, day)),
        overtime,
        overtime_minutes: overtime.reduce((sum, o) => sum + o.minutes, 0),
        overtime_waiting: ots.reduce((sum, o) => sum + (o.status === "PENDING" ? o.minutes : 0), 0),
        overtime_work: extra && { in_at: extra.in_at.toISOString(), out_at: extra.out_at.toISOString() },
        employed: p.here(day),
      }];
    });
  };
  const officeOf = (key: string) => machine.usual.get(key)?.branch?.name ?? machine.usual.get(key)?.name ?? "";

  const accounts = people.map((u): StaffMonth => {
    const key = `u${u.id}`;
    const group: DayRule = isFieldRole(u.role) ? "FIELD" : isCsmStaff(u) ? "CSM" : "OFFICE";
    const account = istDay(u.created_at);
    const joined = u.payProfile?.joined_on ? dayKey(u.payProfile.joined_on) : account;
    const left = u.payProfile?.left_on ? dayKey(u.payProfile.left_on) : null;
    const onPhone = u.attendance.some((a) => a.kind === "DUTY") || u.overtime.some((o) => !o.from_punches && o.status === "APPROVED");
    return {
      key,
      user_id: u.id,
      name: u.name,
      emp_code: empCode(u.username),
      role: group === "FIELD" || (group === "OFFICE" && onPhone) ? (fieldPerson(u).role ?? u.role) : u.role,
      group: group === "FIELD" ? (u.role as FieldRole) : group === "CSM" ? "CSM" : officeGroup(u.role),
      office: u.branch?.name ?? officeOf(key),
      branch_id: u.branch_id,
      days: daysOf({
        key,
        group,
        role: u.role,
        own: u.ownTimings,
        here: (day) => joined <= day && (left ? day <= left : u.is_active),
        account,
        attendance: u.attendance,
        overtime: u.overtime,
        leaves: [...u.leaveRecords, ...u.csmLeaves],
        visits: new Set(u.csmDayRequests.map((v) => dayKey(v.day))),
      }),
    };
  });
  const others = userIds || payroll ? [] : machine.unaccounted
    .filter((p) => branch === null || machine.usual.get(p.number)?.branch_id === branch)
    .map((p): StaffMonth => ({
      key: p.number,
      user_id: null,
      name: p.name!,
      emp_code: p.number,
      role: p.designation ?? "",
      group: "NO_LOGIN",
      office: officeOf(p.number),
      branch_id: machine.usual.get(p.number)?.branch_id ?? null,
      days: daysOf({ key: p.number, group: "OFFICE", here: (day) => machine.since.get(p.number)! <= day, account: "9999", attendance: [], overtime: unaccountedOvertime.filter((o) => o.number === p.number), leaves: [], visits: new Set() }),
    }));
  return [...accounts, ...others].sort(byCode);
}

/** One of the month's late or early days, for the totals: not permitted, not a half day, and never of field staff. */
export const isLate = (d: Pick<StaffDay, "late_no">) => d.late_no !== null;

/** One person's totals over their days. Someone still at work counts as present. */
export function totalsOf({ days, ...person }: StaffMonth) {
  const count = (s: DayStatus) => days.filter((d) => d.status === s).length;
  const add = (of: (d: StaffDay) => number) => days.reduce((sum, d) => sum + of(d), 0);
  const full_days = count("PRESENT");
  const half_days = count("HALF_DAY");
  return {
    ...person,
    full_days,
    half_days,
    days: full_days + half_days / 2,
    /** Days late or left early without permission, the ones that cut a day too. */
    lates: days.filter(isLate).length,
    absent: count("ABSENT"),
    leave: count("ON_LEAVE"),
    day_off: count("DAY_OFF"),
    minutes: add((d) => d.minutes),
    overtimes: add((d) => d.overtime.length),
    overtime_days: add((d) => (d.overtime.length ? 1 : 0)),
    overtime_minutes: add((d) => d.overtime_minutes),
  };
}
