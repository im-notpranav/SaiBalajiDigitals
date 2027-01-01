import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { getSetting } from "../utils/app-settings";
import { attendanceMonth, monthSpan as spanOf } from "../utils/attendance-month";
import { acrossBranches } from "../utils/branch-scope";
import { PayError } from "../utils/pay-error";
import { holdsRole } from "../utils/roles";
import { addDays, dayKey, parseDay, todayIST } from "../utils/work-allocation";
import { closeMissedLogouts } from "./attendance";
import { plainNumber } from "./bio-people";
import { countDays, payLine, type PayLine } from "./payroll";
import { staffDays, type StaffMonth } from "./staff-days";

/**
 * Collects a month's records and works out everyone's pay (owner, 2026-12-30). The days are those of
 * the Attendance page (services/staff-days.ts), and a month is an attendance month: January runs
 * from 21 December to 20 January (owner, 2027-01-01). In the tables it is kept as its first of the month.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const dateWords = (day: string) => parseDay(day).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "21 Dec 2026 to 20 Jan 2027", as payslips and sheets say it. */
export const monthDates = (m: string) => `${dateWords(dayKey(spanOf(m).from))} to ${dateWords(addDays(dayKey(spanOf(m).to), -1))}`;
/** The days of "2027-01": `from` up to, not including, `to`. */
export const monthSpan = (m: string) => spanOf(m);
/** The day a month is kept under. */
export const firstOf = (m: string) => parseDay(`${m}-01`);
/** The month running now. */
export const runningMonth = () => attendanceMonth(todayIST());
/** The month kept under this day. For the month a day of work falls in, see attendanceMonth. */
export const monthKey = (d: Date) => dayKey(d).slice(0, 7);
/** The same day at midnight in India, for columns that hold a moment. */
const ist = (d: Date) => new Date(d.getTime() - 330 * 60_000);
export const isOver = (m: string) => dayKey(monthSpan(m).to) <= todayIST();

/** Holds back anything else that changes the same month's payroll until the transaction ends. */
export const lockPayroll = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(7340, 1)`;

const approvedWords = (month: string) => `The payroll of ${monthName(month)} is approved, so nothing in it can change. The Admin can reopen it while no salary is paid.`;
/** A month already approved never changes: its payslips are made. */
export async function refuseIfApproved(month: string, db: Db = prisma) {
  if ((await db.payrollMonth.findUnique({ where: { month: firstOf(month) } }))?.status === "APPROVED") throw new PayError(409, approvedWords(month));
}
/**
 * For a change to attendance or overtime: refuses when the pay of any of these days is already made,
 * as the change would pay or cut nothing. Holds payroll back until the transaction ends.
 */
export async function refusePaidDays(tx: Prisma.TransactionClient, from: string, to = from) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(7340, 1)`;
  const done = await tx.payrollMonth.findFirst({ where: { status: "APPROVED", month: { gte: firstOf(attendanceMonth(from)), lte: firstOf(attendanceMonth(to)) } }, orderBy: { month: "asc" } });
  if (done) throw new PayError(409, approvedWords(monthKey(done.month)));
}

/** The day the office machines first sent a punch. Before it, nothing is known of office staff. */
const recordedFrom = () => acrossBranches(async () => {
  const day = (await prisma.bioPunch.aggregate({ _min: { day: true } }))._min.day;
  return day && dayKey(day);
});

interface Salary { from_month: string; amount: number }
/**
 * Each person's salaries, newest first. A CSM's is the one their target is worked out from, set by
 * the Super Admin, so it stands in one place only; before their first target it is the one typed here.
 */
export async function salariesOf(ids: number[]): Promise<Map<number, Salary[]>> {
  const mine = { user_id: { in: ids } };
  const [typed, targets, people] = await Promise.all([
    prisma.salaryRate.findMany({ where: mine, orderBy: { from_month: "desc" } }),
    prisma.csmTarget.findMany({ where: mine, orderBy: { from_month: "desc" }, select: { user_id: true, from_month: true, salary: true } }),
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true, extra_roles: true } }),
  ]);
  return new Map(people.map((u) => {
    const own = typed.filter((t) => t.user_id === u.id).map((t) => ({ from_month: monthKey(t.from_month), amount: Number(t.amount) }));
    const set = holdsRole(u, "CSM") ? targets.filter((t) => t.user_id === u.id).map((t) => ({ from_month: monthKey(t.from_month), amount: Number(t.salary) })) : [];
    /** A salary of 0 ends a target, and the one typed here counts again. */
    const at = (m: string) => set.find((t) => t.from_month <= m)?.amount || own.find((t) => t.from_month <= m)?.amount || 0;
    const months = [...new Set([...own, ...set].map((t) => t.from_month))].sort().reverse();
    return [u.id, months.map((from_month) => ({ from_month, amount: at(from_month) })).filter((x) => x.amount)];
  }));
}
/** The CSMs whose salary for this month comes with their target. */
export async function salaryWithTarget(ids: number[], month: string, db: Db = prisma) {
  const rows = await db.csmTarget.findMany({ where: { user_id: { in: ids }, from_month: { lte: firstOf(month) } }, orderBy: { from_month: "desc" }, distinct: ["user_id"], select: { salary: true, user: { select: { id: true, name: true, role: true, extra_roles: true } } } });
  return rows.filter((r) => Number(r.salary) && holdsRole(r.user, "CSM")).map((r) => r.user);
}

export interface PayRow {
  user_id: number;
  name: string;
  emp_code: string;
  role: string;
  /** Null while no salary is set. */
  line: PayLine | null;
  /** The month cannot be sent or approved while one of these stands. */
  problems: string[];
  /** Worth a look, but nothing is held back. */
  notes: string[];
  advance_ids: number[];
}

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everyone's pay for a month as the records stand now. */
export async function workOut(month: string, userId?: number): Promise<PayRow[]> {
  const { from, to } = monthSpan(month);
  await closeMissedLogouts();
  const today = todayIST();
  const people = (await staffDays(from, to, { payroll: true, csms: true, openToday: true, ...(userId && { userIds: [userId] }) })).filter((p) => p.days.some((d) => d.employed || d.status));
  const ids = people.map((p) => p.user_id!);
  const mine = { user_id: { in: ids } };
  const [users, salaries, advances, loans, adjustments, waiting, requests, paidLeave, rates, recorded] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true, extra_roles: true, payProfile: { select: { ot_rate: true } } } }),
    salariesOf(ids),
    prisma.salaryAdvance.findMany({ where: { ...mine, status: "PAID", payslip_id: null, paid_at: { lt: ist(to) } }, orderBy: { id: "asc" } }),
    prisma.loanEntry.groupBy({ by: ["user_id"], where: { ...mine, day: { lt: to } }, _sum: { amount: true } }),
    prisma.payAdjustment.findMany({ where: { ...mine, month: firstOf(month) }, orderBy: { id: "asc" } }),
    prisma.overtimeEntry.groupBy({ by: ["user_id"], where: { ...mine, status: "PENDING", work_date: { gte: from, lt: to } }, _count: { _all: true } }),
    // Salary paid the older way, through a payment request, is not in payroll's own records.
    prisma.paymentRequest.findMany({
      where: { category: { in: ["SALARY_ADVANCE", "SALARY_AMOUNT"] }, status: { in: ["PAID", "CLOSED"] }, paid_at: { gte: ist(from), lt: ist(to) }, payee_name: null, OR: [{ payee_id: { in: ids } }, { payee_id: null, requested_by: { in: ids } }] },
      select: { payee_id: true, requested_by: true, paid_amount: true, amount: true },
    }),
    getSetting("payroll_paid_leave"),
    getSetting("payroll_ot_rates"),
    recordedFrom(),
  ]);

  return people.map((p: StaffMonth): PayRow => {
    const user_id = p.user_id!;
    const user = users.find((u) => u.id === p.user_id)!;
    const salary = salaries.get(user_id)?.find((s) => s.from_month <= month)?.amount ?? 0;
    const days = countDays(p.days, today, recorded);
    const fieldRole = (["PASTER", "HELPER", "DRIVER"] as const).find((r) => holdsRole(user, r));
    const otRate = Number(user.payProfile?.ot_rate ?? rates[fieldRole ?? "OTHER"]);
    const own = advances.filter((a) => a.user_id === p.user_id);
    const line = salary
      ? payLine({
          salary,
          days,
          paid_leave: paidLeave,
          ot_rate: otRate,
          adjustments: adjustments.filter((a) => a.user_id === p.user_id).map((a) => ({ id: a.id, amount: Number(a.amount), reason: a.reason })),
          advances: own.map((a) => ({ id: a.id, amount: Number(a.amount) })),
          owed: Number(loans.find((l) => l.user_id === p.user_id)?._sum.amount ?? 0),
        })
      : null;
    const problems: string[] = [];
    if (!line) problems.push("No salary is set.");
    if (!days.employed_days) problems.push("They worked this month but are not on the staff in it. Check the joining date and the last working day.");
    if (days.blank.length) problems.push(`${plural(days.blank.length, "day")} with no attendance.`);
    if (line && line.gross < 0) problems.push("The changes take off more than the pay.");
    const notes: string[] = [];
    if (days.overtime_minutes && !otRate) notes.push("Overtime was done, but no hourly rate is set, so it adds nothing.");
    const pending = waiting.find((w) => w.user_id === p.user_id)?._count._all ?? 0;
    if (pending) notes.push(`${plural(pending, "overtime entry", "overtime entries")} still waiting for approval, not counted.`);
    const asked = p.days.filter((d) => d.asked).length;
    if (asked) notes.push(`${plural(asked, "day")} with a request that waits for the Admin.`);
    if (days.overtime_only) notes.push(`${plural(days.overtime_only, "working day")} with only night overtime, counted as absent.`);
    if (days.unrecorded) notes.push(`${plural(days.unrecorded, "working day")} before the office machines were connected, not cut.`);
    if (line && line.advances > line.advance_cut) notes.push("The advance is more than the pay. The rest becomes a loan.");
    const other = requests.filter((q) => (q.payee_id ?? q.requested_by) === p.user_id).reduce((s, q) => s + Number(q.paid_amount ?? q.amount), 0);
    if (other) notes.push(`${rupees(other)} of salary was also paid through payment requests this month. It is not taken off here.`);
    return { user_id, name: p.name, emp_code: p.emp_code, role: p.role, line, problems, notes, advance_ids: own.map((a) => a.id) };
  });
}

/**
 * Working days of which nothing is known, in every month not approved yet, from the first payroll
 * month to yesterday. One already asked about waits for the Admin instead. `ranges` holds the same
 * days in runs, a Sunday or holiday between two of them included, to settle a whole run at once.
 */
export async function blankDays() {
  const [start, approved, recorded] = await Promise.all([getSetting("payroll_start_month"), prisma.payrollMonth.findFirst({ where: { status: "APPROVED" }, orderBy: { month: "desc" } }), recordedFrom()]);
  if (!recorded) return [];
  const from = [dayKey(monthSpan(start).from), approved ? dayKey(monthSpan(monthKey(approved.month)).to) : "", recorded].sort().pop()!;
  const today = todayIST();
  if (from >= today) return [];
  await closeMissedLogouts();
  return (await staffDays(parseDay(from), parseDay(today), { payroll: true, csms: true }))
    .map(({ days, ...p }) => {
      const blank = countDays(days.filter((d) => !d.asked), today, recorded).blank;
      const ranges: { from: string; to: string; days: number }[] = [];
      let open = false;
      for (const d of days) {
        if (blank.includes(d.day)) {
          const last = ranges[ranges.length - 1];
          // A request holds at most 60 days, and one month, as payroll is approved by month.
          if (open && last && attendanceMonth(last.from) === attendanceMonth(d.day)) [last.to, last.days] = [d.day, last.days + 1];
          else ranges.push({ from: d.day, to: d.day, days: 1 });
          open = true;
        } else if (!d.day_off) open = false;
      }
      return { ...p, days: blank, ranges };
    })
    .filter((p) => p.days.length);
}

/** People who punched in the month and have no CRM account, so payroll cannot pay them. */
export async function withoutAccount(month: string): Promise<string[]> {
  const { from, to } = monthSpan(month);
  return acrossBranches(async () => {
    const [seen, listed] = await Promise.all([
      prisma.bioPunch.findMany({ where: { day: { gte: from, lt: to } }, distinct: ["number"], select: { number: true } }),
      prisma.bioPerson.findMany({ where: { user_id: null, name: { not: null } }, orderBy: { name: "asc" }, select: { number: true, name: true } }),
    ]);
    const numbers = new Set(seen.map((p) => plainNumber(p.number)));
    return listed.filter((p) => numbers.has(p.number)).map((p) => p.name!);
  });
}

/** What a person owes the company now. */
export const owedBy = async (userId: number, db: Db = prisma) => Number((await db.loanEntry.aggregate({ where: { user_id: userId }, _sum: { amount: true } }))._sum.amount ?? 0);
