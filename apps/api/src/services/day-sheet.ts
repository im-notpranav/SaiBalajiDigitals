import type { JobRepeat, MonthlyJob, OrderStatus, Prisma } from "@prisma/client";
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
import { isRedoToFit, isWarrantyRedo, PRINTABLE, WORKABLE } from "../utils/redo";
import { STATUS_LABELS } from "../utils/payment-workflow";
import { billingFigures, billPayable, EPSILON } from "../utils/order-billing";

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
  /** What the person does about it next; null once it is finished. */
  next: string | null;
  /** Days since the client's bill, on an order that waits for its payment alone. */
  payment_days?: number;
  /** When the step it stands at began. A mark made before this has lapsed (marksOn). */
  since: Date;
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
  stores: { select: { id: true, location: true, no_printing: true, installed_at: true, invoice_id: true, auto_install_undone_at: true } },
  invoices: true,
  adjustments: { where: { status: "Approved" } },
} satisfies Prisma.OrderInclude;
type SheetOrder = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const latest = (dates: (Date | null | undefined)[]): Date | null => {
  const times = dates.filter((d): d is Date => !!d).map((d) => d.getTime());
  return times.length ? new Date(Math.max(...times)) : null;
};

/**
 * When the newest line still to be made was first given, or null when none is left. Newest, so a line
 * added later brings a row back; first, so an operator taking a line already given does not.
 */
const makingSince = (lines: { production_completed: boolean; installed_at: Date | null; machine_assigned_at: Date | null; assignments: { assigned_at: Date }[] }[]): Date | null => {
  const given = lines
    .filter((i) => !i.production_completed && !i.installed_at)
    .map((i) => [i.machine_assigned_at, ...i.assignments.map((a) => a.assigned_at)].filter((d): d is Date => !!d).map((d) => d.getTime()))
    .filter((times) => times.length > 0);
  return latest(given.map((times) => new Date(Math.min(...times))));
};

/** Work made again that is still to be fitted: approved, or an urgent reprint that goes ahead of its approval. */
const redoLeft = (o: SheetOrder) =>
  o.items.filter((i) => isRedoToFit(i) || (i.redo_state === "PENDING" && i.redo_kind === "URGENT_REPRINT" && !i.installed_at));

/** What the CSM does at each stage of an order (utils/order-stage.ts). */
const ORDER_NEXT: Record<string, string> = {
  "Unassigned / ready to bill": "Get it started in production",
  "In production": "Follow up the printing",
  "Awaiting installation": "Get it installed",
  "Awaiting billing": "Get it billed",
  "Pending (billing / payment)": "See what is left to bill",
  "Awaiting payment": "Ask the client for the payment",
  "Warranty work open": "Get the warranty work done",
  "Reprint open": "Get the reprint made and fitted",
};

const billedInFull = (o: SheetOrder) => o.status === "BillingCompleted" || (o.status === "Pending" && billingFigures(o).fully_billed);

/** When the order came to the stage it is at, from what happened and never from a mere edit. */
function stageStart(o: SheetOrder, stage: string, since: Date): Date {
  if (stage === "In production") return makingSince(o.items) ?? since;
  if (stage === "Awaiting billing") return latest(o.stores.map((s) => s.installed_at)) ?? o.created_at;
  if (stage === "Awaiting payment" || stage.startsWith("Pending")) return latest(o.invoices.map((i) => i.created_at)) ?? o.created_at;
  return since;
}

/** An order waiting for its client's payment alone is off the sheet for this many days (owner, 2027-01-01). */
export const PAYMENT_WAIT_DAYS = 60;

/**
 * For an open order with nothing left but the client's payment: the day its wait counts from, which is
 * the date of the latest bill still standing, or the day the work was finished where that has no date.
 * Null while anything else is left to install or bill, or a reprint or warranty work is to be fitted.
 */
export function paymentWait(o: SheetOrder): { from: Date; billed_at: Date } | null {
  // The same rule as deriveStatus: a store on a bill is past installation, unless it was opened again.
  const fitted = o.stores.every((s) => s.installed_at || (s.invoice_id && !s.auto_install_undone_at));
  if (!billedInFull(o) || !fitted || redoLeft(o).length) return null;
  const live = o.invoices.filter((i) => billPayable(i) > EPSILON);
  const installed = latest(o.stores.map((s) => s.installed_at));
  return {
    from: latest(live.map((i) => i.billing_date)) ?? installed ?? latest(o.invoices.map((i) => i.billing_completed_at)) ?? o.created_at,
    billed_at: latest(o.invoices.map((i) => i.created_at)) ?? o.created_at,
  };
}

/** Work details without the "For Ravi, on leave" note a covering CSM's sheet puts before them. It is never part of the order. */
export const withoutLeaveNote = (text: string | null) => text?.replace(/^(For [^\n]{1,100}?, on leave(\. |\.?$))+/, "").trim() || null;

const BILLED: OrderStatus[] = ["BillingCompleted", "Pending"];

/** A CSM's own orders, from the day each was created until it is closed, and on a leave's day those of the CSM they cover. */
async function csmRows(userId: number, w: DayWindow): Promise<SheetRow[]> {
  const covered = await coveredBy(userId, w.day);
  const awayName = new Map(covered.map((c) => [c.id, c.name]));
  const theirs: Prisma.OrderWhereInput = { created_by: { in: [userId, ...awayName.keys()] }, merged_into_id: null, created_at: { lt: w.end } };
  const [orders, billed] = await Promise.all([
    prisma.order.findMany({
      where: {
        ...theirs,
        status: { notIn: BILLED },
        OR: [{ created_at: { gte: w.start } }, { status: { notIn: CLOSED_STATUSES } }, { closed_at: { gte: w.start } }, { updated_at: { gte: w.start } }],
      },
      include: orderInclude,
      orderBy: { created_at: "desc" },
      take: LIMIT,
    }),
    // Kept apart, oldest first: most wait quietly for a payment, and the ones unpaid for longest must not be cut off.
    prisma.order.findMany({ where: { ...theirs, status: { in: BILLED } }, include: orderInclude, orderBy: { created_at: "asc" }, take: LIMIT }),
  ]);
  return [...orders, ...billed]
    .flatMap((o): SheetRow[] => {
      const stage = currentStage(o);
      const wait = stage ? paymentWait(o) : null;
      const payment_days = wait ? ageingDays(wait.from, null, w.day) : undefined;
      const quiet = payment_days !== undefined && payment_days <= PAYMENT_WAIT_DAYS;
      // Off the sheet from the day it was billed; the days before that still show it.
      if (wait && quiet && wait.billed_at < w.end) return [];
      const row = {
        kind: "order" as const,
        ref_id: o.id,
        date: o.created_at,
        order_id: o.id,
        order_no: o.order_no,
        client_name: o.client_name,
        area: areasOf(o.stores.map((s) => s.location)),
        work: [awayName.has(o.created_by ?? 0) ? `For ${awayName.get(o.created_by!)}, on leave` : null, o.work_details].filter(Boolean).join(". ") || null,
      };
      if (!stage) return [{ ...row, status: o.cancelled_at ? "Cancelled" : "Completed", next: null, since: o.created_at, done_at: o.closed_at ?? o.updated_at }];
      if (wait && quiet) return [{ ...row, status: "Billed", next: null, since: wait.billed_at, done_at: wait.billed_at }];
      // Billed in full, but a store, or work made again, is still to be fitted.
      const redo = billedInFull(o) ? redoLeft(o) : [];
      const status = wait ? "Awaiting payment" : redo.length ? (redo.every(isWarrantyRedo) ? "Warranty work open" : "Reprint open") : stage.stage === "Awaiting payment" ? "Awaiting installation" : stage.stage;
      return [
        {
          ...row,
          status,
          next: ORDER_NEXT[status] ?? null,
          ...(wait ? { payment_days } : {}),
          since: latest([stageStart(o, stage.stage, stage.since), ...redo.map((i) => i.redo_decided_at ?? i.redo_at)])!,
          done_at: null,
        },
      ];
    })
    .filter((r) => onSheet(r.date, r.done_at, w));
}

/** Orders with lines sent to production, one row each, for the Production Executive. */
async function productionRows(w: DayWindow): Promise<SheetRow[]> {
  const orders = await prisma.order.findMany({
    where: {
      merged_into_id: null,
      cancelled_at: null,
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
      next: done ? null : "Get the rest of the lines made",
      since: makingSince(given) ?? date,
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
          { completed: false, orderItem: { production_completed: false, installed_at: null, order: { cancelled_at: null }, AND: [PRINTABLE, OPEN_WORK] } },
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
            order: { cancelled_at: null },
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
  const row = (i: (typeof waiting)[number], date: Date, done: Date | null, status: string, next: string): SheetRow => ({
    kind: "line",
    ref_id: i.id,
    date,
    order_id: i.order.id,
    order_no: i.order.order_no,
    client_name: i.order.client_name,
    area: i.orderStore.location,
    work: `${sNo(i.orderStore.s_no)} ${i.orderStore.store_name}, line ${i.s_no}: ${i.media}, ${sizeText(i.width_inches, i.height_inches)}, qty ${Number(i.qty)}`,
    status,
    next: done ? null : next,
    since: date,
    done_at: done,
  });
  const rows = taken.map((a) => {
    const i = a.orderItem;
    const done = a.completed || i.production_completed || i.installed_at ? (a.completed_at ?? i.production_completed_at ?? i.installed_at ?? a.assigned_at) : null;
    return row(i, a.assigned_at, done, i.installed_at ? "Installed" : done ? "Made" : "In production", "Finish it and mark it made");
  });
  const seen = new Set(rows.map((r) => r.ref_id));
  for (const i of waiting) if (!seen.has(i.id)) rows.push(row(i, i.machine_assigned_at ?? i.order.created_at, null, "Waiting on your machine", "Take it and print it"));
  return rows.filter((r) => onSheet(r.date, r.done_at, w));
}

/** Orders waiting for their design files, and those whose design was set that day. */
async function designRows(w: DayWindow): Promise<SheetRow[]> {
  const orders = await prisma.order.findMany({
    where: {
      merged_into_id: null,
      created_at: { lt: w.end },
      items: { some: {} },
      cancelled_at: null,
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
      next: o.design_path ? null : "Set where its design files are",
      since: o.created_at,
      done_at: o.design_path ? (o.design_set_at ?? o.created_at) : null,
    }))
    .filter((r) => onSheet(r.date, r.done_at, w));
}

const JOB_NEXT: Record<string, string> = { ASSIGNED: "Start the job", STARTED: "Finish the job", HOLD: "Find out when it can go on" };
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
      started_at: true, field_flag_at: true, sent_back_at: true,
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
    next: JOB_NEXT[j.status] ?? null,
    // One moved to a later day is new work again, and so is one started, sent back, or stopped by its
    // team. The job keeps no time for a hold the Production Manager sets, so a mark outlives that.
    since: latest([new Date(j.start_date.getTime() - IST_MS), j.started_at, j.field_flag_at, j.sent_back_at])!,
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
    next: r.status === "SUBMITTED" ? null : "Do the recce and submit it",
    since: r.created_at,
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
      id: true, status: true, created_at: true, submitted_at: true, decided_at: true, updated_at: true, asked_note: true, return_reason: true,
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
      next: done ? null : b.status === "SUBMITTED" ? "Check the bill and confirm it" : b.status === "RETURNED" ? "Wait for the corrected bill" : "Make the bill",
      since: latest([b.created_at, b.submitted_at])!,
      done_at: done ? (b.decided_at ?? b.updated_at) : null,
    };
  });
}

const PAYMENT_NEXT: Record<string, string> = {
  CCM_REVIEW: "Check the request and decide",
  INFO_REQUESTED: "Wait for their answer",
  PAYMENT_PENDING: "Make the payment",
  PAID: "Check its bills and close it",
};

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
    next: PAYMENT_NEXT[p.status] ?? null,
    since: p.status_changed_at,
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

// ---------------------------------------------------------------------------------------
// Marks: completed and deleted on one's own sheet (owner, 2027-01-01)
// ---------------------------------------------------------------------------------------

/**
 * Kinds of mark beside SHEET_KINDS. A job the Admin gave is never removed by the person it was given
 * to, only marked as taken off, so the Admin's list still counts it: one day's copy, or the repeating job.
 * The person's own remark on a copy is kept in the same row, so the Admin's remarks stay as written.
 */
export const GIVEN_MARK = "given";
export const REPEAT_MARK = "repeat";

type Marked = { done_at: Date | null; hidden_at: Date | null };

/**
 * A listed row with the person's own marks on it. A mark holds for the step it was made in: once the
 * order, bill or payment moves on to a new one, the row comes back. Going back to an earlier step
 * does not bring it back, since that step began before the mark.
 */
export function withMark(r: SheetRow, mark: Marked | undefined): SheetRow & { marked: boolean; hidden: boolean } {
  const holds = (at: Date | null | undefined): at is Date => !!at && at >= r.since;
  const done = !r.done_at && holds(mark?.done_at) ? mark!.done_at : null;
  return { ...r, done_at: r.done_at ?? done, marked: !!done, hidden: holds(mark?.hidden_at) };
}

/** Marks these of the person's given jobs as taken off their sheet. */
export async function takeOff(tx: Prisma.TransactionClient, userId: number, kind: typeof GIVEN_MARK | typeof REPEAT_MARK, ids: number[]) {
  const hidden_at = new Date();
  await tx.daySheetRemark.createMany({ data: ids.map((ref_id) => ({ user_id: userId, kind, ref_id, remark: "", hidden_at })), skipDuplicates: true });
  await tx.daySheetRemark.updateMany({ where: { user_id: userId, kind, ref_id: { in: ids } }, data: { hidden_at } });
  // And nothing reminds them of it.
  if (kind === GIVEN_MARK) await tx.daySheetEntry.updateMany({ where: { id: { in: ids }, remind_at: { not: null }, reminded_at: null }, data: { reminded_at: hidden_at } });
}

/** Which of these given jobs the person took off their sheet, and when. */
export async function takenOff(kind: typeof GIVEN_MARK | typeof REPEAT_MARK, ids: number[]): Promise<Map<number, Date>> {
  if (!ids.length) return new Map();
  const marks = await prisma.daySheetRemark.findMany({ where: { kind, ref_id: { in: ids }, hidden_at: { not: null } }, select: { ref_id: true, hidden_at: true } });
  return new Map(marks.map((m) => [m.ref_id, m.hidden_at!]));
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
// Repeating jobs (owner, 2026-12-26 monthly; 2027-01-01 daily, weekly and every few days)
// ---------------------------------------------------------------------------------------

/**
 * The activity of a daily job's copies. One not done belongs to its own day and is not carried to the
 * next, which has a new copy: otherwise a week away would leave a pile of the same job.
 */
export const DAILY_COPY = "Daily";

const dayText = (d: Date) => d.toISOString().slice(0, 10);
/** Days as plain numbers; number 0 was a Thursday. */
const dayNo = (day: string) => Date.parse(day) / DAY_MS;
const dayOf = (n: number) => new Date(n * DAY_MS);
const weekdayOf = (n: number) => (n + 4) % 7;

/** When a job repeats. Without `repeat` it is monthly, as every one was at first. */
export interface Repeating {
  starts_on: Date;
  last_day: Date | null;
  repeat?: JobRepeat;
  weekdays?: number[];
  every_days?: number | null;
}
const NO_HOLIDAYS: ReadonlySet<string> = new Set();

/** Public holidays from a day on, for the daily jobs. They are the same for every branch. */
export const holidaysFrom = async (day: string): Promise<ReadonlySet<string>> =>
  new Set((await prisma.publicHoliday.findMany({ where: { day: { gte: dayWindow(day).date } }, select: { day: true } })).map((h) => dayText(h.day)));

/** Whether the job falls on a day, from its first day on. Only a daily one leaves out Sundays and holidays. */
function fallsOn(job: Repeating, n: number, holidays: ReadonlySet<string>): boolean {
  const start = dayNo(dayText(job.starts_on));
  switch (job.repeat ?? "MONTHLY") {
    case "DAILY":
      return weekdayOf(n) !== 0 && !holidays.has(dayText(dayOf(n)));
    case "WEEKLY":
      return !!job.weekdays?.includes(weekdayOf(n));
    case "CUSTOM":
      return !!job.every_days && (n - start) % job.every_days === 0;
    default: {
      // A short month has it on its last day.
      const d = dayOf(n);
      const lastOfMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      return d.getUTCDate() === Math.min(job.starts_on.getUTCDate(), lastOfMonth);
    }
  }
}

/** The day after the last one it was put on the sheet, or its first day. */
const openFrom = (job: Repeating) => Math.max(dayNo(dayText(job.starts_on)), job.last_day ? dayNo(dayText(job.last_day)) + 1 : -Infinity);

/**
 * The latest day up to `today` the job was due and is not on the sheet yet, or null. Of several days
 * missed while the server was off, only the latest is added; of a daily job only today's.
 */
export function monthlyDue(job: Repeating, today: string, holidays = NO_HOLIDAYS): string | null {
  const t = dayNo(today);
  const from = Math.max(openFrom(job), job.repeat === "DAILY" ? t : t - 366);
  for (let n = t; n >= from; n--) if (fallsOn(job, n, holidays)) return dayText(dayOf(n));
  return null;
}

/** The next day the job comes up, from `today` on. */
export function monthlyNext(job: Repeating, today: string, holidays = NO_HOLIDAYS): string {
  const from = Math.max(openFrom(job), dayNo(today));
  for (let n = from; n < from + 400; n++) if (fallsOn(job, n, holidays)) return dayText(dayOf(n));
  return dayText(dayOf(from));
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** "Every working day", "Every Monday and Friday", "Every month on the 5th", "Every 3 days". */
export function repeatText(job: Repeating): string {
  if (job.repeat === "DAILY") return "Every working day";
  if (job.repeat === "WEEKLY") {
    const names = (job.weekdays ?? []).map((d) => WEEKDAYS[d]!);
    return names.length === 7 ? "Every day of the week" : `Every ${names.join(", ").replace(/, ([^,]*)$/, " and $1")}`;
  }
  if (job.repeat === "CUSTOM") return `Every ${job.every_days} days`;
  return `Every month on the ${ordinal(job.starts_on.getUTCDate())}`;
}

/** A repeating job's copy for one day. */
export const copyOf = (j: Omit<MonthlyJob, "created_at" | "updated_at">, day: string, remind_at: Date | null): Prisma.DaySheetEntryCreateManyInput => ({
  user_id: j.user_id, day: dayWindow(day).date, note: j.note, client_name: j.client_name, area: j.area, remarks: j.remarks, order_id: j.order_id, monthly_id: j.id,
  given_by: j.given_by, batch: j.batch, remind_at, ...(j.repeat === "DAILY" ? { activity: DAILY_COPY } : {}),
});
export const reminderOn = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);

/**
 * Puts every repeating job that has come due on its owner's day sheet, with its reminder; returns how
 * many. `silent` leaves out a reminder whose time has already passed, for a job just written.
 */
export async function addMonthlyJobs(now = new Date(), only?: { id: number; silent: boolean }): Promise<number> {
  const today = istDay(now);
  const { date: todayDate } = dayWindow(today);
  const found = await prisma.monthlyJob.findMany({
    where: {
      ...(only ? { id: only.id } : {}),
      starts_on: { lte: todayDate },
      OR: [{ last_day: null }, { last_day: { lt: todayDate } }],
      user: { is_active: true, deleted_at: null },
    },
  });
  const holidays = found.some((j) => j.repeat === "DAILY") ? await holidaysFrom(today) : undefined;
  const due = found.flatMap((j) => {
    const day = monthlyDue(j, today, holidays);
    return day ? [{ j, day }] : [];
  });
  const stopped = await takenOff(REPEAT_MARK, due.filter(({ j }) => j.batch).map(({ j }) => j.id));
  let added = 0;
  for (const { j, day } of due) {
    if (stopped.has(j.id)) continue;
    const { date } = dayWindow(day);
    const remind_at = reminderOn(day, j.time);
    await prisma.$transaction(async (tx) => {
      // Claimed first, so two servers never add the same day twice.
      const claim = await tx.monthlyJob.updateMany({ where: { id: j.id, OR: [{ last_day: null }, { last_day: { lt: date } }] }, data: { last_day: date } });
      if (!claim.count) return;
      await tx.daySheetEntry.create({ data: copyOf(j, day, only?.silent && remind_at <= now ? null : remind_at) });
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
    // The day's repeating jobs first, so their reminders are found in the same run.
    addMonthlyJobs()
      .catch((err) => console.error("Repeating jobs failed:", err?.message ?? err))
      .then(() => sendDaySheetReminders())
      .catch((err) => console.error("Day sheet reminders failed:", err?.message ?? err));
  }, 60_000);
  timer.unref();
}
