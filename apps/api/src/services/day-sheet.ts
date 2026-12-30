import { coveredBy } from "../utils/csm-cover";
import { sizeText } from "../utils/line-money";
/**
 * The work a day sheet lists by itself (owner, 2026-12-25): what was given to the person that day,
 * and what was given earlier and was still not finished on it. Each role has its own kind of work.
 * Manual jobs are kept apart (DaySheetEntry): only those are completed on the sheet itself.
 * No row carries money, so a sheet can be shown to anyone who may open it.
 */
import { prisma } from "../utils/prisma";
import { CLOSED_STATUSES } from "../utils/order-status";
import { currentStage } from "../utils/order-stage";
import { OTHERS_LINE } from "../utils/install";
import { WAITING_PART } from "../utils/line-machines";
import { OPEN_WORK } from "../utils/operator-lines";
import { PRINTABLE, WORKABLE } from "../utils/redo";
import { STATUS_LABELS } from "../utils/payment-workflow";

const IST_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;
/** More rows than anyone reads in a day; the newest are kept. */
const LIMIT = 500;

export const SHEET_KINDS = ["order", "production", "design", "line", "job", "recce", "bill", "payment"] as const;
export type SheetKind = (typeof SHEET_KINDS)[number];

export interface SheetRow {
  kind: SheetKind;
  ref_id: number;
  /** When the work was given; for an order, when it was created. */
  date: Date;
  order_id: number | null;
  order_no: string | null;
  client_name: string | null;
  area: string | null;
  work: string | null;
  status: string;
  done_at: Date | null;
}

export interface DayWindow {
  /** The day as YYYY-MM-DD. */
  day: string;
  start: Date;
  end: Date;
  /** The day as a date column holds it. */
  date: Date;
}

export const istDay = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);

export function dayWindow(day: string): DayWindow {
  const date = new Date(`${day}T00:00:00.000Z`);
  const start = new Date(date.getTime() - IST_MS);
  return { day, date, start, end: new Date(start.getTime() + DAY_MS) };
}

/** Whole days from the work being given to the sheet's day, or to when it was finished. */
export function ageingDays(from: Date, done: Date | null, day: string): number {
  const last = done && istDay(done) < day ? istDay(done) : day;
  return Math.max(0, Math.round((Date.parse(last) - Date.parse(istDay(from))) / DAY_MS));
}

/** Given by the end of the day, and that day's own or not finished before it. */
export const onSheet = (given: Date, done: Date | null, w: DayWindow) => given < w.end && (given >= w.start || !done || done >= w.start);

const areasOf = (names: (string | null | undefined)[]) => {
  const all = [...new Set(names.map((n) => n?.trim()).filter((n): n is string => !!n))];
  return all.length ? `${all.slice(0, 3).join(", ")}${all.length > 3 ? ` +${all.length - 3}` : ""}` : null;
};
const orderCols = { id: true, order_no: true, client_name: true } as const;
const sNo = (n: number) => `S${String(n).padStart(2, "0")}`;

const orderInclude = {
  items: { include: { assignments: { select: { id: true, assigned_at: true } } } },
  stores: { select: { id: true, location: true, no_printing: true, installed_at: true } },
  invoices: true,
} as const;

/** Work details without the "For Ravi, on leave" note a covering CSM's sheet puts before them. It is never part of the order. */
export const withoutLeaveNote = (text: string | null) => text?.replace(/^(For [^\n]{1,100}?, on leave(\. |\.?$))+/, "").trim() || null;

/** A CSM's own orders, from the day each was created until it is closed, and on a leave's day those of the CSM they cover. */
async function csmRows(userId: number, w: DayWindow): Promise<SheetRow[]> {
  const covered = await coveredBy(userId, w.day);
  const awayName = new Map(covered.map((c) => [c.id, c.name]));
  const orders = await prisma.order.findMany({
    where: {
      created_by: { in: [userId, ...awayName.keys()] },
      merged_into_id: null,
      created_at: { lt: w.end },
      OR: [{ created_at: { gte: w.start } }, { status: { notIn: CLOSED_STATUSES } }, { closed_at: { gte: w.start } }, { updated_at: { gte: w.start } }],
    },
    include: orderInclude,
    orderBy: { created_at: "desc" },
    take: LIMIT,
  });
  return orders
    .map((o) => ({
      kind: "order" as const,
      ref_id: o.id,
      date: o.created_at,
      order_id: o.id,
      order_no: o.order_no,
      client_name: o.client_name,
      area: areasOf(o.stores.map((s) => s.location)),
      work: [awayName.has(o.created_by ?? 0) ? `For ${awayName.get(o.created_by!)}, on leave` : null, o.work_details].filter(Boolean).join(". ") || null,
      status: currentStage(o)?.stage ?? "Completed",
      done_at: (CLOSED_STATUSES as string[]).includes(o.status) ? (o.closed_at ?? o.updated_at) : null,
    }))
    .filter((r) => onSheet(r.date, r.done_at, w));
}

/** Orders with lines sent to production, one row each, for the Production Executive. */
async function productionRows(w: DayWindow): Promise<SheetRow[]> {
  const orders = await prisma.order.findMany({
    where: {
      merged_into_id: null,
      items: {
        some: {
          NOT: OTHERS_LINE,
          orderStore: { no_printing: false },
          AND: [
            { OR: [{ assignments: { some: {} } }, { machine_id: { not: null }, returned_at: null }] },
            {
              OR: [
                { production_completed: false, installed_at: null, AND: [WORKABLE] },
                { production_completed_at: { gte: w.start } },
                { installed_at: { gte: w.start } },
                { machine_assigned_at: { gte: w.start, lt: w.end } },
              ],
            },
          ],
        },
      },
    },
    select: {
      ...orderCols,
      created_at: true,
      work_details: true,
      items: {
        where: { NOT: OTHERS_LINE, orderStore: { no_printing: false }, AND: [PRINTABLE] },
        select: {
          machine_id: true, returned_at: true, machine_assigned_at: true, production_completed: true, production_completed_at: true, installed_at: true,
          assignments: { select: { assigned_at: true } },
          orderStore: { select: { location: true } },
        },
      },
    },
    orderBy: { created_at: "desc" },
    take: LIMIT,
  });
  const rows: SheetRow[] = [];
  for (const o of orders) {
    const given = o.items.filter((i) => i.assignments.length > 0 || (i.machine_id && !i.returned_at));
    if (!given.length) continue;
    const times = given.flatMap((i) => [i.machine_assigned_at, ...i.assignments.map((a) => a.assigned_at)]).filter((d): d is Date => !!d);
    const date = times.length ? new Date(Math.min(...times.map((d) => d.getTime()))) : o.created_at;
    const made = given.filter((i) => i.production_completed || i.installed_at);
    const done = made.length === given.length ? new Date(Math.max(...made.map((i) => (i.production_completed_at ?? i.installed_at ?? date).getTime()))) : null;
    if (!onSheet(date, done, w)) continue;
    rows.push({
      kind: "production",
      ref_id: o.id,
      date,
      order_id: o.id,
      order_no: o.order_no,
      client_name: o.client_name,
      area: areasOf(given.map((i) => i.orderStore.location)),
      work: [`${made.length} of ${given.length} ${given.length === 1 ? "line" : "lines"} made`, o.work_details].filter(Boolean).join(". "),
      status: done ? "Production complete" : "In production",
      done_at: done,
    });
  }
  return rows;
}

const lineSelect = {
  id: true, s_no: true, media: true, width_inches: true, height_inches: true, qty: true, machine_assigned_at: true,
  production_completed: true, production_completed_at: true, installed_at: true,
  order: { select: { ...orderCols, status: true, created_at: true } },
  orderStore: { select: { s_no: true, store_name: true, location: true } },
} as const;

/** An operator's lines: those they took, and those waiting on their machines. */
async function operatorRows(userId: number, w: DayWindow): Promise<SheetRow[]> {
  const mine = await prisma.operatorMachine.findMany({ where: { user_id: userId }, select: { machine_id: true } });
  const ids = mine.map((m) => m.machine_id);
  const [taken, waiting] = await Promise.all([
    prisma.orderItemAssignment.findMany({
      where: {
        user_id: userId,
        assigned_at: { lt: w.end },
        OR: [
          { assigned_at: { gte: w.start } },
          { completed_at: { gte: w.start } },
          { completed: false, orderItem: { production_completed: false, installed_at: null, AND: [PRINTABLE, OPEN_WORK] } },
        ],
      },
      select: { assigned_at: true, completed: true, completed_at: true, orderItem: { select: lineSelect } },
      orderBy: { assigned_at: "desc" },
      take: LIMIT,
    }),
    ids.length
      ? prisma.orderItem.findMany({
          where: {
            production_completed: false,
            installed_at: null,
            AND: [PRINTABLE, OPEN_WORK],
            OR: [
              { machine_id: { in: ids }, returned_at: null, assignments: { none: {} }, parts: { none: {} } },
              { parts: { some: { machine_id: { in: ids }, ...WAITING_PART } } },
            ],
            NOT: OTHERS_LINE,
          },
          select: lineSelect,
          orderBy: { machine_assigned_at: "desc" },
          take: LIMIT,
        })
      : [],
  ]);
  const row = (i: (typeof waiting)[number], date: Date, done: Date | null, status: string): SheetRow => ({
    kind: "line",
    ref_id: i.id,
    date,
    order_id: i.order.id,
    order_no: i.order.order_no,
    client_name: i.order.client_name,
    area: i.orderStore.location,
    work: `${sNo(i.orderStore.s_no)} ${i.orderStore.store_name}, line ${i.s_no}: ${i.media}, ${sizeText(i.width_inches, i.height_inches)}, qty ${Number(i.qty)}`,
    status,
    done_at: done,
  });
  const rows = taken.map((a) => {
    const i = a.orderItem;
    const done = a.completed || i.production_completed || i.installed_at ? (a.completed_at ?? i.production_completed_at ?? i.installed_at ?? a.assigned_at) : null;
    return row(i, a.assigned_at, done, i.installed_at ? "Installed" : done ? "Made" : "In production");
  });
  const seen = new Set(rows.map((r) => r.ref_id));
  for (const i of waiting) if (!seen.has(i.id)) rows.push(row(i, i.machine_assigned_at ?? i.order.created_at, null, "Waiting on your machine"));
  return rows.filter((r) => onSheet(r.date, r.done_at, w));
}

/** Orders waiting for their design files, and those whose design was set that day. */
async function designRows(w: DayWindow): Promise<SheetRow[]> {
  const orders = await prisma.order.findMany({
    where: {
      merged_into_id: null,
      created_at: { lt: w.end },
      items: { some: {} },
      OR: [{ design_path: null, status: "Active" }, { design_set_at: { gte: w.start } }, { created_at: { gte: w.start } }],
    },
    select: { ...orderCols, created_at: true, design_path: true, design_set_at: true, work_details: true, stores: { select: { location: true } } },
    orderBy: { created_at: "desc" },
    take: LIMIT,
  });
  return orders
    .map((o) => ({
      kind: "design" as const,
      ref_id: o.id,
      date: o.created_at,
      order_id: o.id,
      order_no: o.order_no,
      client_name: o.client_name,
      area: areasOf(o.stores.map((s) => s.location)),
      work: o.work_details,
      status: o.design_path ? "Design set" : "Design not set",
      done_at: o.design_path ? (o.design_set_at ?? o.created_at) : null,
    }))
    .filter((r) => onSheet(r.date, r.done_at, w));
}

const JOB_STATUS: Record<string, string> = { ASSIGNED: "Assigned", STARTED: "Started", COMPLETED: "Completed", HOLD: "On hold", CANCELLED: "Cancelled" };

/** Field jobs: every one for the Production Manager, a person's own for field staff. */
async function jobRows(memberId: number | null, w: DayWindow): Promise<SheetRow[]> {
  const jobs = await prisma.workJob.findMany({
    where: {
      status: { not: "CANCELLED" },
      start_date: { lte: w.date },
      ...(memberId ? { members: { some: { user_id: memberId } } } : {}),
      OR: [{ status: { not: "COMPLETED" } }, { end_date: { gte: w.date } }, { completed_at: { gte: w.start } }],
    },
    select: {
      id: true, status: true, start_date: true, work_details: true, completion_note: true, completed_at: true, updated_at: true,
      area: { select: { name: true } },
      order: { select: { ...orderCols, stores: { select: { location: true } } } },
      members: { select: { user: { select: { name: true } } } },
    },
    orderBy: { start_date: "desc" },
    take: LIMIT,
  });
  return jobs.map((j) => ({
    kind: "job" as const,
    ref_id: j.id,
    // A job's date column is a plain day; IST midnight of it keeps the ageing on the same calendar.
    date: new Date(j.start_date.getTime() - IST_MS),
    order_id: j.order?.id ?? null,
    order_no: j.order?.order_no ?? null,
    client_name: j.order?.client_name ?? null,
    area: j.area?.name ?? areasOf(j.order?.stores.map((s) => s.location) ?? []),
    work: [j.work_details, memberId ? null : j.members.map((m) => m.user.name).join(", "), j.completion_note].filter(Boolean).join(". ") || null,
    status: JOB_STATUS[j.status] ?? j.status,
    done_at: j.status === "COMPLETED" ? (j.completed_at ?? j.updated_at) : null,
  }));
}

/** Recces given to a paster or helper, or started by them. */
async function recceRows(userId: number, w: DayWindow): Promise<SheetRow[]> {
  const recces = await prisma.recce.findMany({
    where: { created_by: userId, created_at: { lt: w.end }, OR: [{ status: "DRAFT" }, { submitted_at: { gte: w.start } }, { created_at: { gte: w.start } }] },
    select: { id: true, recce_no: true, status: true, client_name: true, store_name: true, area_name: true, created_at: true, submitted_at: true, order: { select: orderCols } },
    orderBy: { created_at: "desc" },
    take: LIMIT,
  });
  return recces.map((r) => ({
    kind: "recce" as const,
    ref_id: r.id,
    date: r.created_at,
    order_id: r.order?.id ?? null,
    order_no: r.order?.order_no ?? r.recce_no,
    client_name: r.client_name || null,
    area: r.area_name || null,
    work: `Recce${r.store_name ? `: ${r.store_name}` : ""}`,
    status: r.status === "SUBMITTED" ? "Submitted" : "To do",
    done_at: r.status === "SUBMITTED" ? (r.submitted_at ?? r.created_at) : null,
  }));
}

/** Bills the CSMs asked Accounts for. */
async function billRows(w: DayWindow): Promise<SheetRow[]> {
  const asks = await prisma.billRequest.findMany({
    where: {
      created_at: { lt: w.end },
      OR: [{ status: { notIn: ["CONFIRMED", "CANCELLED"] } }, { decided_at: { gte: w.start } }, { created_at: { gte: w.start } }],
    },
    select: {
      id: true, status: true, created_at: true, decided_at: true, updated_at: true, asked_note: true, return_reason: true,
      order: { select: { ...orderCols, stores: { select: { location: true } } } },
    },
    orderBy: { created_at: "desc" },
    take: LIMIT,
  });
  return asks.map((b) => {
    const done = b.status === "CONFIRMED" || b.status === "CANCELLED";
    return {
      kind: "bill" as const,
      ref_id: b.id,
      date: b.created_at,
      order_id: b.order.id,
      order_no: b.order.order_no,
      client_name: b.order.client_name,
      area: areasOf(b.order.stores.map((s) => s.location)),
      work: ["Make the bill", b.asked_note].filter(Boolean).join(". "),
      status: b.status === "CONFIRMED" ? "Bill made" : b.status === "CANCELLED" ? (b.return_reason ? "Sent back" : "Withdrawn") : "Bill requested",
      done_at: done ? (b.decided_at ?? b.updated_at) : null,
    };
  });
}

/** Payment requests that reached the Cost Control Manager. */
async function paymentRows(w: DayWindow): Promise<SheetRow[]> {
  const requests = await prisma.paymentRequest.findMany({
    where: {
      created_at: { lt: w.end },
      status: { not: "ADMIN_REVIEW" },
      OR: [{ status: { in: ["CCM_REVIEW", "INFO_REQUESTED", "PAYMENT_PENDING", "PAID"] } }, { status_changed_at: { gte: w.start } }, { created_at: { gte: w.start } }],
    },
    select: {
      id: true, request_no: true, status: true, purpose: true, created_at: true, status_changed_at: true, closed_at: true,
      order: { select: { ...orderCols, stores: { select: { location: true } } } },
    },
    orderBy: { created_at: "desc" },
    take: LIMIT,
  });
  return requests.map((p) => ({
    kind: "payment" as const,
    ref_id: p.id,
    date: p.created_at,
    order_id: p.order.id,
    order_no: p.order.order_no,
    client_name: p.order.client_name,
    area: areasOf(p.order.stores.map((s) => s.location)),
    work: [p.request_no, p.purpose].filter(Boolean).join(": "),
    status: STATUS_LABELS[p.status],
    done_at: ["CLOSED", "REJECTED", "CANCELLED"].includes(p.status) ? (p.closed_at ?? p.status_changed_at) : null,
  }));
}

/** Everything the system lists on a person's sheet, for every role they hold. Unfinished first, oldest on top. */
export async function sheetRows(userId: number, roles: string[], w: DayWindow): Promise<SheetRow[]> {
  const has = (...any: string[]) => any.some((r) => roles.includes(r));
  const parts = await Promise.all([
    // An admin or Production Manager may own orders too.
    has("CSM", "ADMIN", "OPERATION_MANAGER") ? csmRows(userId, w) : [],
    has("PRODUCTION_MANAGER") ? productionRows(w) : [],
    has("PRODUCTION") ? operatorRows(userId, w) : [],
    has("DESIGNER") ? designRows(w) : [],
    has("OPERATION_MANAGER") ? jobRows(null, w) : has("PASTER", "HELPER", "DRIVER") ? jobRows(userId, w) : [],
    has("PASTER", "HELPER") ? recceRows(userId, w) : [],
    has("ACCOUNTS") ? billRows(w) : [],
    has("COST_CONTROL_MANAGER") ? paymentRows(w) : [],
  ]);
  return parts.flat().sort((a, b) => Number(!!a.done_at) - Number(!!b.done_at) || a.date.getTime() - b.date.getTime());
}

export const REMINDER_TITLE = "Day sheet reminder";

/** Sends the reminders that are due on manual jobs not completed yet; returns how many. */
export async function sendDaySheetReminders(now = new Date()): Promise<number> {
  const due = await prisma.daySheetEntry.findMany({
    where: { remind_at: { lte: now }, reminded_at: null, completed_at: null, user: { is_active: true, deleted_at: null } },
    select: { id: true, user_id: true, note: true, client_name: true, day: true, remind_at: true, remind_again_at: true },
    take: 200,
  });
  let sent = 0;
  for (const e of due) {
    // Claimed first, so two servers or a slow run never remind twice.
    // One with a second time, as a leave's call has, waits for that next.
    const again = e.remind_again_at && e.remind_again_at > now ? e.remind_again_at : null;
    const claim = await prisma.daySheetEntry.updateMany({
      where: { id: e.id, reminded_at: null, completed_at: null, remind_at: e.remind_at },
      data: { ...(again ? { remind_at: again } : { reminded_at: now }), remind_again_at: null },
    });
    if (!claim.count) continue;
    await prisma.notification.create({
      data: {
        user_id: e.user_id,
        title: REMINDER_TITLE,
        body: `${e.note.slice(0, 200)}${e.client_name ? ` (${e.client_name})` : ""}`,
        kind: "warning",
        link: "daysheet",
      },
    });
    sent++;
  }
  return sent;
}

// ---------------------------------------------------------------------------------------
// Monthly work (owner, 2026-12-26)
// ---------------------------------------------------------------------------------------

const dayText = (d: Date) => d.toISOString().slice(0, 10);

/** A monthly job's day in the month `offset` months from `day`'s; a short month has it on its last day. */
function dueInMonth(startsOn: Date, day: string, offset: number): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  const lastOfMonth = new Date(Date.UTC(y, m + offset, 0)).getUTCDate();
  return dayText(new Date(Date.UTC(y, m - 1 + offset, Math.min(startsOn.getUTCDate(), lastOfMonth))));
}

type Monthly = { starts_on: Date; last_day: Date | null };

/** The latest day up to `today` the job was due and is not on the sheet yet, or null. */
export function monthlyDue(job: Monthly, today: string): string | null {
  const due = [0, -1].map((n) => dueInMonth(job.starts_on, today, n)).find((d) => d <= today)!;
  return due < dayText(job.starts_on) || (job.last_day && dayText(job.last_day) >= due) ? null : due;
}

/** The next day the job comes up, from `today` on. */
export function monthlyNext(job: Monthly, today: string): string {
  const start = dayText(job.starts_on);
  const from = start > today ? start : today;
  const ahead = [0, 1, 2].map((n) => dueInMonth(job.starts_on, from, n));
  return ahead.find((d) => d >= from && !(job.last_day && dayText(job.last_day) >= d))!;
}

/**
 * Puts every monthly job that has come due on its owner's day sheet, with its reminder; returns how
 * many. `silent` leaves out a reminder whose time has already passed, for a job just written.
 */
export async function addMonthlyJobs(now = new Date(), only?: { id: number; silent: boolean }): Promise<number> {
  const today = istDay(now);
  const jobs = await prisma.monthlyJob.findMany({
    where: { ...(only ? { id: only.id } : {}), starts_on: { lte: dayWindow(today).date }, user: { is_active: true, deleted_at: null } },
  });
  let added = 0;
  for (const j of jobs) {
    const day = monthlyDue(j, today);
    if (!day) continue;
    const { date } = dayWindow(day);
    const remind_at = new Date(`${day}T${j.time}:00+05:30`);
    await prisma.$transaction(async (tx) => {
      // Claimed first, so two servers never add the same month twice.
      const claim = await tx.monthlyJob.updateMany({ where: { id: j.id, OR: [{ last_day: null }, { last_day: { lt: date } }] }, data: { last_day: date } });
      if (!claim.count) return;
      await tx.daySheetEntry.create({
        data: {
          user_id: j.user_id, day: date, note: j.note, client_name: j.client_name, area: j.area, remarks: j.remarks, order_id: j.order_id, monthly_id: j.id,
          remind_at: only?.silent && remind_at <= now ? null : remind_at,
        },
      });
      added++;
    });
  }
  return added;
}

let timer: NodeJS.Timeout | null = null;

/** Reminders are set to the minute, so they are looked for every minute. */
export function startDaySheetReminders() {
  if (timer) return;
  timer = setInterval(() => {
    // The month's jobs first, so their reminders are found in the same run.
    addMonthlyJobs()
      .catch((err) => console.error("Monthly jobs failed:", err?.message ?? err))
      .then(() => sendDaySheetReminders())
      .catch((err) => console.error("Day sheet reminders failed:", err?.message ?? err));
  }, 60_000);
  timer.unref();
}
