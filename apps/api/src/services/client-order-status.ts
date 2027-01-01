/**
 * Where each of a client's orders is and for how long (owner, 2026-12-31): their dashboard's figures
 * by order date, and the Order Status page. The stage and its days are the ones our own dashboards
 * use (utils/order-stage.ts), so the client and the CSM read the same number. The client sees the
 * order's value before GST; no rate, line amount or staff name leaves here.
 */
import type { Prisma } from "@prisma/client";
import { closedAt, businessDaysBetween, currentStage } from "../utils/order-stage";
import { OPEN_STATUSES } from "../utils/order-status";
import { computeTotals } from "../utils/order-totals";
import { prisma } from "../utils/prisma";
import { storeLines } from "../utils/redo";
import { round2, type ReportRange } from "../utils/report-range";

/** The states an order passes through, in order. The words the client reads are in the web app. */
export const CLIENT_STATES = ["received", "production", "installation", "billing", "payment", "completed", "cancelled"] as const;
export type ClientState = (typeof CLIENT_STATES)[number];

const STATE_OF: Record<string, ClientState> = {
  "Unassigned / ready to bill": "received",
  "In production": "production",
  "Awaiting installation": "installation",
  "Awaiting billing": "billing",
  "Awaiting payment": "payment",
  "Pending (billing / payment)": "payment",
};

const INCLUDE = {
  items: { include: { assignments: { select: { assigned_at: true } } } },
  adjustments: { where: { status: "Approved" as const } },
  stores: { orderBy: { s_no: "asc" as const }, select: { id: true, store_name: true, location: true, installed_at: true, installed_by: true, no_printing: true } },
  invoices: true,
} satisfies Prisma.OrderInclude;
type Loaded = Prisma.OrderGetPayload<{ include: typeof INCLUDE }>;

export function statusOf(o: Loaded, now = new Date()) {
  const stage = currentStage(o);
  const lines = storeLines(o.items);
  // An order entered late counts from its own date; one dated ahead, from the day it was entered.
  const start = o.date < o.created_at ? o.date : o.created_at;
  return {
    state: o.cancelled_at ? ("cancelled" as const) : (stage ? STATE_OF[stage.stage] : "completed") ?? "received",
    /** When it came to this state; for a completed or cancelled order, when it was. */
    state_since: stage ? stage.since : (o.cancelled_at ?? closedAt(o)),
    /** Working days in this state; null once completed. */
    state_days: stage ? stage.days_in_stage : null,
    /** Working days from the order to today, or to its completion. */
    order_days: businessDaysBetween(start, stage ? now : (o.cancelled_at ?? closedAt(o))),
    /** Before GST; null while the order has no lines yet, and for a cancelled one. */
    order_amount: o.items.length && !o.cancelled_at ? computeTotals(o.items, o.adjustments).total_amount : null,
    order_qty: round2(lines.reduce((t, i) => t + Number(i.qty), 0)),
  };
}

const own = (clientId: number): Prisma.OrderWhereInput => ({ client_id: clientId, merged_into_id: null });

/** One order's status, for its details page. */
export async function orderStatus(clientId: number, id: number) {
  const o = await prisma.order.findFirst({ where: { ...own(clientId), id }, include: INCLUDE });
  return o && statusOf(o);
}

/** The client's orders dated in the range, the newest first. */
export async function statusRows(clientId: number, range: Pick<ReportRange, "start" | "end">, now = new Date()) {
  const orders = await prisma.order.findMany({
    where: { ...own(clientId), date: { gte: range.start, lt: range.end } },
    include: INCLUDE,
    orderBy: [{ date: "desc" }, { id: "desc" }],
  });
  return orders.map((o) => ({
    id: o.id,
    order_no: o.order_no,
    date: o.date,
    po_number: o.po_number,
    stores: o.stores.map((s) => ({ store_name: s.store_name, location: s.location })),
    ...statusOf(o, now),
  }));
}
export type StatusRow = Awaited<ReturnType<typeof statusRows>>[number];

/** Orders, value and pieces, in all and in each state. A cancelled order is only under its own. */
export function figuresOf(rows: Pick<StatusRow, "state" | "order_amount" | "order_qty">[]) {
  const sum = (list: typeof rows) => ({
    orders: list.length,
    amount: round2(list.reduce((t, r) => t + (r.order_amount ?? 0), 0)),
    qty: round2(list.reduce((t, r) => t + r.order_qty, 0)),
  });
  return { total: sum(rows.filter((r) => r.state !== "cancelled")), states: Object.fromEntries(CLIENT_STATES.map((s) => [s, sum(rows.filter((r) => r.state === s))])) as Record<ClientState, ReturnType<typeof sum>> };
}

/** Open orders dated before the range, so that none is missed because of the dates picked. */
export async function olderOpen(clientId: number, range: Pick<ReportRange, "start">) {
  const r = await prisma.order.aggregate({
    where: { ...own(clientId), status: { in: OPEN_STATUSES }, date: { lt: range.start } },
    _count: { _all: true },
    _min: { date: true },
  });
  return { orders: r._count._all, from: r._min.date };
}
