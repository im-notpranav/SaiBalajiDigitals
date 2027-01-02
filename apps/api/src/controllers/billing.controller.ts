import { csmFilter } from "../utils/csm-cover";
import { ownedBy } from "../utils/client-owner";
import { liveClientAsk } from "./client-billing.controller";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { fyOrderWhere, inFy, type Fy } from "../utils/fy";
import { authorisedRoom, billingFigures, billPayable, CREDIT_FIELDS, installedValue, stampBillingComplete, systemBills } from "../utils/order-billing";
import { businessDaysBetween } from "../utils/order-stage";
import { recomputeOrderStatus } from "../utils/order-derive";
import { isClosed, NOT_CANCELLED } from "../utils/order-status";
import { creditDaysOf, isNoBill } from "../utils/cash-bill";
import { billTags, TAG_FIELDS, type BillTags } from "../utils/bill-tags";
import { cashContactsFor, notBilledNames, unbilledCashOrders, type CashContact } from "../utils/cash-customer";
import { serializeDecimals } from "../utils/serialize";
import { notifyUser } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { deciderSays } from "../utils/approval-kinds";

/**
 * Accounts after the bills (role review phase 3, 2026-12-11):
 *  - close short (D14 b): Accounts asks, the admin approves or rejects;
 *  - order value (D14 c): the admin sets what the order is worth;
 *  - overdue (D15): unpaid bills past the client's credit days.
 * Force close with write-off (D14 a) is forceCloseOrder in orders.controller.
 */

const DAY_MS = 86_400_000;
const IST_MS = 5.5 * 3_600_000;
/** Days since the epoch on India's calendar, so "today" turns at midnight IST. */
const istDay = (d: Date | number) => Math.floor((new Date(d).getTime() + IST_MS) / DAY_MS);
/** Midnight IST that starts the given IST day, as a Date. */
const istMidnight = (day: number) => new Date(day * DAY_MS - IST_MS);

const BILLING_INCLUDE = { items: true, adjustments: { where: { status: "Approved" as const } }, invoices: true, payments: true };

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
const setActor = (tx: any, userId: number) => tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

// ---------------------------------------------------------------------------
// Close short (D14 b)
// ---------------------------------------------------------------------------

const closeRequestSchema = z.object({ reason: z.string().trim().min(5, "Say why the order should close short.").max(500) });
const decideSchema = z.object({ note: z.string().trim().max(500).optional().nullable() });

const requestInclude = {
  order: { select: { id: true, order_no: true, client_name: true, creator_name: true, status: true } },
  requester: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
} as const;

/** POST /api/orders/:id/close-requests — Accounts asks the admin to close a billed order short. */
export const requestCloseShort = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = closeRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const user = req.user!;
    const order = await prisma.order.findUnique({ where: { id }, include: BILLING_INCLUDE });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (isClosed(order.status)) return res.status(400).json({ message: "This order is already closed." });
    if (order.invoices.length === 0) return res.status(400).json({ message: "Raise a bill first. An order with no bill is closed by the admin." });
    const f = billingFigures(order);
    if (f.short < 0.005) return res.status(400).json({ message: "Nothing is short: the order is billed and paid in full." });

    const request = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      if (await tx.closeRequest.findFirst({ where: { order_id: id, status: "Requested" } })) {
        throw new HttpError(409, "A close-short request is already waiting for the admin on this order.");
      }
      return tx.closeRequest.create({
        data: { order_id: id, reason: parsed.data.reason, short_amount: f.short, requested_by: user.id },
        include: requestInclude,
      });
    });
    const alternate = await prisma.user.findFirst({where:{id:{not:user.id},is_active:true,deleted_at:null,OR:[{role:"ADMIN"},{extra_roles:{has:"ADMIN"}}]},select:{id:true}});
    await notifyApprovers({
      kinds: ["CLOSE_SHORT"],
      parties: [user.id],
      title: `${alternate ? "Close short asked" : "Independent reviewer needed"}: ${order.order_no}`,
      body: `${user.name} asks to close ${order.order_no} (${order.client_name}) with ${inr(f.short)} not received. Reason: ${parsed.data.reason}`,
      orderId: order.id,
      item: `close_short/${request.id}`,
    }).catch(() => {});
    return res.status(201).json(serializeDecimals({ request }));
  } catch (err) {
    return fail(res, err, "requestCloseShort");
  }
};

/** GET /api/billing/close-requests?status=Requested|Approved|Rejected */
export const listCloseRequests = async (req: Request, res: Response) => {
  try {
    const status = String(req.query.status || "Requested");
    if (!["Requested", "Approved", "Rejected"].includes(status)) return res.status(400).json({ message: "Unknown status" });
    const requests = await prisma.closeRequest.findMany({
      where: { status: status as any },
      include: requestInclude,
      orderBy: { created_at: "desc" },
      take: 200,
    });
    return res.json(serializeDecimals({ requests }));
  } catch (err) {
    return fail(res, err, "listCloseRequests");
  }
};

/** POST /api/billing/close-requests/:id/approve — the order closes; what is not received is written off. */
export const approveCloseRequest = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: "Invalid input" });
    const user = req.user!;
    const { decided, order, short } = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const request = await tx.closeRequest.findUnique({ where: { id } });
      if (request?.requested_by === user.id) throw new HttpError(403, "Another administrator must decide this request.");
      if (!request) throw new HttpError(404, "Request not found");
      if (request.status !== "Requested") throw new HttpError(409, "This request has already been decided.");
      const order = await tx.order.findUnique({ where: { id: request.order_id }, include: BILLING_INCLUDE });
      if (!order) throw new HttpError(404, "Order not found");
      if (isClosed(order.status)) throw new HttpError(409, "This order is already closed.");
      const f = billingFigures(order);
      const { count } = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        data: {
          status: "Completed",
          remarks: "Other",
          remarks_other_text: `Closed short: ${request.reason}`.slice(0, 500),
          closed_at: new Date(),
          closed_by: user.id,
          write_off_amount: f.short,
        },
      });
      if (count === 0) throw new HttpError(409, "This order has just changed. Refresh and try again.");
      const decided = await tx.closeRequest.update({
        where: { id },
        data: { status: "Approved", decided_by: user.id, decided_at: new Date(), decision_note: parsed.data.note || null },
        include: requestInclude,
      });
      return { decided, order, short: f.short };
    });
    const told = new Set([decided.requested_by, order.created_by].filter((x): x is number => !!x));
    for (const uid of told)
      await notifyUser(uid, `${order.order_no} closed short`, `${deciderSays(user)} closed it; ${inr(short)} written off.`, "info", order.id).catch(() => {});
    return res.json(serializeDecimals({ request: decided }));
  } catch (err) {
    return fail(res, err, "approveCloseRequest");
  }
};

/** POST /api/billing/close-requests/:id/reject — needs a note for Accounts. */
export const rejectCloseRequest = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    const note = parsed.success ? parsed.data.note?.trim() : "";
    if (!note) return res.status(400).json({ message: "Say why, for Accounts." });
    const user = req.user!;
    const decided = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const pending = await tx.closeRequest.findUnique({where:{id}});
      if (pending?.requested_by === user.id) throw new HttpError(403, "Another administrator must decide this request.");
      const { count } = await tx.closeRequest.updateMany({
        where: { id, status: "Requested" },
        data: { status: "Rejected", decided_by: user.id, decided_at: new Date(), decision_note: note },
      });
      if (count === 0) throw new HttpError(409, "This request is gone or already decided.");
      return tx.closeRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
    });
    if (decided.requested_by)
      await notifyUser(decided.requested_by, `Close short refused: ${decided.order.order_no}`, `${deciderSays(user)} said: ${note}`, "warning", decided.order_id).catch(() => {});
    return res.json(serializeDecimals({ request: decided }));
  } catch (err) {
    return fail(res, err, "rejectCloseRequest");
  }
};

// ---------------------------------------------------------------------------
// Order value (D14 c)
// ---------------------------------------------------------------------------

const valueSchema = z.object({
  value: z.coerce.number().min(0).max(100_000_000),
  reason: z.string().trim().min(3, "Say why the value changes.").max(400),
});

/**
 * POST /api/orders/:id/value — the admin sets what the order is worth. The difference is kept
 * as an approved whole-order Extra / Less Amount, so reports and the audit trail show it. The
 * order then re-derives: billed and paid in full, it closes by itself.
 */
export const setOrderValue = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = valueSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const { value, reason } = parsed.data;
    const user = req.user!;
    const result = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const order = await tx.order.findUnique({
        where: { id },
        include: { ...BILLING_INCLUDE, stores: { select: { id: true }, orderBy: { s_no: "asc" }, take: 1 } },
      });
      if (!order) throw new HttpError(404, "Order not found");
      if (isClosed(order.status)) throw new HttpError(400, "This order is already closed.");
      if (order.stores.length === 0) throw new HttpError(400, "This order has no stores yet.");
      const f = billingFigures(order);
      const diff = Math.round((value - f.value) * 100) / 100;
      if (Math.abs(diff) < 0.005) throw new HttpError(400, `The order is already worth ${inr(f.value)}.`);
      if (value < f.billed - 0.005) throw new HttpError(400, `${inr(f.billed)} is already billed. Edit a bill before setting a lower value.`);
      await tx.orderAdjustment.create({
        data: {
          order_id: id,
          order_store_id: order.stores[0]!.id,
          type: diff > 0 ? "ExtraAmount" : "LessAmount",
          amount: Math.abs(diff),
          requested_amount: Math.abs(diff),
          reason: `Order value set to ${inr(value)}: ${reason}`.slice(0, 500),
          status: "Approved",
          requested_by: user.id,
          decided_by: user.id,
          decided_at: new Date(),
        },
      });
      await tx.orderChangeLog.create({
        data: { order_id: id, changed_by: user.id, field_changed: "Order Value", old_value: inr(f.value), new_value: `${inr(value)} (${reason})` },
      });
      await stampBillingComplete(tx, id);
      const status = await recomputeOrderStatus(tx, id);
      const fresh = await tx.order.findUniqueOrThrow({ where: { id }, include: BILLING_INCLUDE });
      return { order, status, billing: billingFigures(fresh) };
    });
    if (result.order.created_by)
      await notifyUser(
        result.order.created_by,
        `${result.order.order_no} value changed`,
        `The admin set the order value to ${inr(value)}. ${reason}`,
        "info",
        id,
      ).catch(() => {});
    return res.json(serializeDecimals({ status: result.status, billing: result.billing }));
  } catch (err) {
    return fail(res, err, "setOrderValue");
  }
};

// ---------------------------------------------------------------------------
// Overdue (D15)
// ---------------------------------------------------------------------------

export interface OverdueBill {
  invoice_id: number;
  invoice_no: string;
  order_id: number;
  order_no: string;
  client_name: string;
  csm_name: string;
  billing_date: string;
  due_date: string;
  credit_days: number;
  /** Tax included, less its credit notes: what the client owes on the bill. */
  bill_amount: number;
  amount_received: number;
  outstanding: number;
  days_overdue: number;
}

/**
 * Every bill not paid in full whose due date (billing date + the client's credit days) has
 * passed, most overdue first. Bills on orders closed by hand are written off, so left out.
 */
export async function overdueBills(now = new Date()): Promise<OverdueBill[]> {
  const [invoices, clients] = await Promise.all([
    prisma.invoice.findMany({
      where: { billing_date: { not: null }, order: { status: { not: "Completed" } } },
      select: {
        id: true,
        invoice_no: true,
        bill_amount: true,
        tax_amount: true,
        ...CREDIT_FIELDS,
        amount_received: true,
        billing_date: true,
        order: { select: { id: true, order_no: true, client_name: true, creator_name: true } },
      },
    }),
    prisma.client.findMany({ select: { name: true, credit_days: true } }),
  ]);
  const creditOf = new Map(clients.map((c) => [c.name.toLowerCase(), c.credit_days]));
  const today = istDay(now);
  const out: OverdueBill[] = [];
  for (const i of invoices) {
    const bill = billPayable(i);
    const received = Number(i.amount_received ?? 0);
    const outstanding = Math.round((bill - received) * 100) / 100;
    if (outstanding < 0.005) continue;
    const credit = creditOf.get(i.order.client_name.toLowerCase()) ?? 30;
    const dueDay = istDay(i.billing_date!) + credit;
    const days = today - dueDay;
    if (days <= 0) continue;
    out.push({
      invoice_id: i.id,
      invoice_no: i.invoice_no,
      order_id: i.order.id,
      order_no: i.order.order_no,
      client_name: i.order.client_name,
      csm_name: i.order.creator_name,
      billing_date: i.billing_date!.toISOString(),
      due_date: istMidnight(dueDay).toISOString(),
      credit_days: credit,
      bill_amount: bill,
      amount_received: received,
      outstanding,
      days_overdue: days,
    });
  }
  return out.sort((a, b) => b.billing_date.localeCompare(a.billing_date) || b.invoice_id - a.invoice_id);
}

/**
 * Overdue bills for the financial year picked in the top bar: those billed in it, or in the
 * current FY every unpaid one, as an unpaid bill carries forward (change list 2026-12-12 B).
 */
export const overdueInFy = (bills: OverdueBill[], fy: Fy | null | undefined): OverdueBill[] =>
  !fy || fy.current ? bills : bills.filter((b) => inFy(b.billing_date, fy));

/** GET /api/billing/overdue — the bills, their total, and a per-client summary. */
export const getOverdueBills = async (req: Request, res: Response) => {
  try {
    const due = overdueInFy(await overdueBills(), req.fy);
    const orders = await prisma.order.findMany({
      where: { id: { in: [...new Set(due.map((b) => b.order_id))] } },
      select: { id: true, status: true, cancelled_at: true, items: true, adjustments: { where: { status: "Approved" } }, invoices: { select: TAG_FIELDS } },
    });
    const tags = new Map(orders.map((o) => [o.id, billTags(o)]));
    const bills = due.map((b) => ({ ...b, bill_tags: tags.get(b.order_id) ?? null }));
    const byClient = new Map<string, { client_name: string; bills: number; outstanding: number; oldest_days: number }>();
    for (const b of bills) {
      const c = byClient.get(b.client_name) ?? { client_name: b.client_name, bills: 0, outstanding: 0, oldest_days: 0 };
      c.bills++;
      c.outstanding = Math.round((c.outstanding + b.outstanding) * 100) / 100;
      c.oldest_days = Math.max(c.oldest_days, b.days_overdue);
      byClient.set(b.client_name, c);
    }
    return res.json({
      count: bills.length,
      outstanding: Math.round(bills.reduce((s, b) => s + b.outstanding, 0) * 100) / 100,
      clients: [...byClient.values()].sort((a, b) => b.outstanding - a.outstanding),
      bills,
    });
  } catch (err) {
    return fail(res, err, "getOverdueBills");
  }
};

/** Payments dated today (IST): the accountant dashboard's "Today's collections". */
export async function todaysCollections(now = new Date()) {
  const start = istMidnight(istDay(now));
  const end = new Date(start.getTime() + DAY_MS);
  const rows = await prisma.orderPayment.findMany({
    where: { paid_on: { gte: start, lt: end } },
    select: {
      id: true,
      amount: true,
      paid_on: true,
      method: true,
      order: { select: { id: true, order_no: true, client_name: true } },
      recorder: { select: { name: true } },
    },
    orderBy: [{ paid_on: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    payment_id: r.id,
    order_id: r.order.id,
    order_no: r.order.order_no,
    client_name: r.order.client_name,
    amount: Number(r.amount),
    method: r.method,
    received_at: r.paid_on.toISOString(),
    recorded_by: r.recorder?.name ?? null,
  }));
}

/** Everything received from `start` up to `end`. */
export async function collectedBetween(start: Date, end: Date): Promise<number> {
  const sum = await prisma.orderPayment.aggregate({ where: { paid_on: { gte: start, lt: end } }, _sum: { amount: true } });
  return Number(sum._sum.amount ?? 0);
}


// ---------------------------------------------------------------------------
// Accountant: Pending Invoicing and Receivables (change list 2026-12-20 H, renamed 2026-12-22)
// ---------------------------------------------------------------------------

export interface ToBillRow {
  cash_review: boolean;
  advance_limit: number;
  id: number;
  order_no: string;
  csm_id: number | null;
  csm_name: string;
  client_name: string;
  status: string;
  store_count: number;
  stores_installed: number;
  order_value: number;
  installed_value: number;
  billed: number;
  /** Installed work not yet on a bill: the most a bill may be now. */
  can_bill_now: number;
  days_waiting: number;
  waiting_since: string;
  lines_installed: number;
  line_count: number;
  /** Whether there is still a CSM to ask for the bill. */
  csm_active: boolean;
  /** The CSM's open request for this bill, if any. */
  request_id: number | null;
  requested_at: string | null;
  /** When Accounts last reminded the CSM to ask for the bill. */
  reminded_at: string | null;
  /** When the client asked for this bill from their portal. */
  client_asked_at: string | null;
  bill_tags: BillTags | null;
}

/** The orders whose bills this CSM may ask for: their own, and those of clients they look after or back up. */
export async function csmBillScope(userId: number): Promise<Prisma.OrderWhereInput> {
  const clients = await prisma.client.findMany({
    where: { OR: [ownedBy(userId), { is_active: true, branchCsms: { some: { backup_csm_user_id: csmFilter(userId), backup_finance: true } } }] },
    select: { id: true },
  });
  return { OR: [{ created_by: csmFilter(userId) }, { client_id: { in: clients.map((c) => c.id) } }] };
}

/**
 * Orders with installed work not yet on a bill, the newest first (owner, 2026-12-24). A cash customer's
 * order is left out until something is billed on it: the system bills it when installed.
 */
export async function toBillRows(fy: Fy | null | undefined, now = new Date(), only: Prisma.OrderWhereInput = {}): Promise<ToBillRow[]> {
  const orders = await prisma.order.findMany({
    where: {
      AND: [only, NOT_CANCELLED, ...(fy ? [fyOrderWhere(fy)] : [])],
      OR: [
        { cash_review_at: { not: null }, cash_reviewed_by: null },
        { status: { notIn: ["Completed", "PaymentReceived"] },
          OR: [{ stores: { some: { installed_at: { not: null } } } }, { items: { some: { installed_at: { not: null } } } }, { advance_limit: { gt: 0 } }] },
      ],
    },
    include: {
      items: true,
      adjustments: { where: { status: "Approved" } },
      stores: { select: { id: true, installed_at: true, invoice_id: true } },
      invoices: { select: { ...TAG_FIELDS, amount_received: true, created_at: true } },
      creator: { select: { is_active: true } },
      billRequests: { where: { status: { in: ["REQUESTED", "SUBMITTED", "RETURNED"] } }, select: { id: true, created_at: true }, take: 1 },
    },
  });
  const notBilled = await notBilledNames();
  const rows: ToBillRow[] = [];
  for (const o of orders) {
    // A cash or No Bill order is billed by the system once every store is installed, so it waits
    // till then. One fully installed with no bill (installed before cash bills existed, or of no
    // value then) is listed, so the accountant can still bill it.
    const advance = Number(o.advance_limit);
    if (systemBills(o, notBilled.has(o.client_name.toLowerCase()))) continue;
    const review = !!o.cash_review_at && !o.cash_reviewed_by;
    const f = billingFigures(o);
    const can = authorisedRoom(o);
    if (!review && can < 0.005) continue;
    const free = new Set(o.stores.filter((s) => s.invoice_id === null).map((s) => s.id));
    const waiting = [
      ...o.stores.filter((s) => s.installed_at && free.has(s.id)).map((s) => s.installed_at!.getTime()),
      ...o.items.filter((i) => i.installed_at && free.has(i.order_store_id)).map((i) => i.installed_at!.getTime()),
    ];
    const since = review ? o.cash_review_at! : new Date(waiting.length ? Math.min(...waiting) : Math.max(o.date.getTime(), ...o.stores.filter((s) => s.installed_at).map((s) => s.installed_at!.getTime())));
    rows.push({
      id: o.id,
      order_no: o.order_no,
      csm_id: o.created_by,
      csm_name: o.creator_name,
      client_name: o.client_name,
      status: o.status,
      store_count: o.stores.length,
      stores_installed: o.stores.filter((s) => s.installed_at).length,
      order_value: f.value,
      installed_value: installedValue(o),
      billed: f.billed,
      can_bill_now: can,
      cash_review: review,
      advance_limit: advance,
      days_waiting: businessDaysBetween(since, now),
      waiting_since: since.toISOString(),
      lines_installed: o.items.filter((i) => i.installed_at).length,
      line_count: o.items.length,
      csm_active: !!o.creator?.is_active,
      request_id: o.billRequests[0]?.id ?? null,
      requested_at: o.billRequests[0]?.created_at.toISOString() ?? null,
      reminded_at: o.invoice_reminded_at?.toISOString() ?? null,
      client_asked_at: liveClientAsk(o)?.toISOString() ?? null,
      bill_tags: billTags(o),
    });
  }
  return rows.sort((a, b) => b.waiting_since.localeCompare(a.waiting_since) || b.id - a.id);
}

/** GET /api/billing/to-bill — work not billed yet; a CSM gets the orders whose bills they may ask for. */
export const getToBill = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const rows = await toBillRows(req.fy, new Date(), user.role === "CSM" ? await csmBillScope(user.id) : {});
    const total = Math.round(rows.reduce((s, r) => s + r.can_bill_now, 0) * 100) / 100;
    return res.json({ orders: rows, total });
  } catch (err) {
    return fail(res, err, "getToBill");
  }
};

export type BillState = "unpaid" | "part_paid" | "paid" | "closed";

export interface BillRow {
  /** Null for a cash customer's order whose bill comes at the installation (2026-12-28). */
  invoice_id: number | null;
  invoice_no: string | null;
  is_cash: boolean;
  /** A No Bill client's: no tax invoice, numbered by the system on the NB series. */
  no_bill: boolean;
  /** Who the cash order is for, with the phone and area. */
  cash_contact: CashContact | null;
  /** A rate on the order is not approved yet, so its amount may change. */
  rate_waiting: boolean;
  order_date: string;
  order_id: number;
  order_no: string;
  client_name: string;
  csm_id: number | null;
  csm_name: string;
  tax_amount: number;
  /** Tax included, less its credit notes: what the client owes on the bill. */
  bill_amount: number;
  amount_received: number;
  outstanding: number;
  billing_date: string | null;
  due_date: string | null;
  days_overdue: number;
  paid_at: string | null;
  state: BillState;
  /** The signed second copy and the client's GRN (owner, 2026-12-30), as YYYY-MM-DD. */
  second_copy_on: string | null;
  grn_needed: boolean;
  grn_no: string | null;
  grn_received_on: string | null;
  /** What is still to bill on its order, and the bills whose second copy is out (owner, 2027-01-02). */
  bill_tags?: BillTags | null;
}

const BILL_VIEWS = ["collect", "overdue", "paid", "all"] as const;
type BillView = (typeof BILL_VIEWS)[number];

/**
 * GET /api/billing/bills?view=collect|overdue|paid|all — the Receivables list: every bill
 * raised, with what is still to collect. Bills of the picked FY; in the current FY an unpaid
 * bill from before carries forward. A cash customer's order is here from the day it is made, with
 * its order value, and gives way to its cash bill once installed (owner, 2026-12-28).
 */
export const getBills = async (req: Request, res: Response) => {
  try {
    const view: BillView = BILL_VIEWS.includes(req.query.view as BillView) ? (req.query.view as BillView) : "collect";
    const now = new Date();
    const invoices = await prisma.invoice.findMany({
      select: {
        id: true,
        invoice_no: true,
        is_cash: true,
        bill_amount: true,
        tax_amount: true,
        ...CREDIT_FIELDS,
        amount_received: true,
        billing_date: true,
        created_at: true,
        payment_received_at: true,
        second_copy_on: true,
        grn_needed: true,
        grn_no: true,
        grn_received_on: true,
        order: { select: { id: true, order_no: true, client_name: true, created_by: true, creator_name: true, status: true, date: true } },
      },
      orderBy: { id: "desc" },
    });
    const clients = await prisma.client.findMany({ select: { name: true, credit_days: true } });
    const creditOf = new Map(clients.map((c) => [c.name.toLowerCase(), c.credit_days]));
    const today = istDay(now);
    const fy = req.fy;
    const unbilled = await unbilledCashOrders();
    const contacts = await cashContactsFor([...unbilled, ...invoices.map((i) => i.order)]);
    const all: BillRow[] = [];
    for (const o of unbilled) {
      const { value, received, short } = o.figures;
      const state: BillState = short < 0.005 ? "paid" : received > 0 ? "part_paid" : "unpaid";
      if (fy && !inFy(o.date.toISOString(), fy) && !(fy.current && state !== "paid")) continue;
      all.push({
        invoice_id: null,
        invoice_no: null,
        is_cash: !o.no_bill,
        no_bill: o.no_bill,
        cash_contact: contacts.get(o.id) ?? null,
        rate_waiting: o.rate_waiting,
        order_date: o.date.toISOString(),
        order_id: o.id,
        order_no: o.order_no,
        client_name: o.client_name,
        csm_id: o.created_by,
        csm_name: o.creator_name,
        tax_amount: 0,
        bill_amount: value,
        amount_received: received,
        outstanding: short,
        billing_date: null,
        due_date: null,
        days_overdue: 0,
        paid_at: o.last_paid_on?.toISOString() ?? null,
        state,
        second_copy_on: null,
        grn_needed: false,
        grn_no: null,
        grn_received_on: null,
      });
    }
    for (const i of invoices) {
      const bill = billPayable(i);
      const received = Number(i.amount_received ?? 0);
      const outstanding = Math.round(Math.max(0, bill - received) * 100) / 100;
      const closed = i.order.status === "Completed" && outstanding >= 0.005;
      const state: BillState = closed ? "closed" : outstanding < 0.005 ? "paid" : received > 0 ? "part_paid" : "unpaid";
      const billedOn = i.billing_date ?? i.created_at;
      const inPicked = !fy || inFy(billedOn.toISOString(), fy) || (fy.current && (state === "unpaid" || state === "part_paid"));
      if (!inPicked) continue;
      const credit = creditDaysOf(i, creditOf.get(i.order.client_name.toLowerCase()));
      const dueDay = istDay(billedOn) + credit;
      const open = state === "unpaid" || state === "part_paid";
      all.push({
        invoice_id: i.id,
        invoice_no: i.invoice_no,
        is_cash: i.is_cash && !isNoBill(i),
        no_bill: isNoBill(i),
        cash_contact: contacts.get(i.order.id) ?? null,
        rate_waiting: false,
        order_date: i.order.date.toISOString(),
        order_id: i.order.id,
        order_no: i.order.order_no,
        client_name: i.order.client_name,
        csm_id: i.order.created_by,
        csm_name: i.order.creator_name,
        tax_amount: Math.round((Number(i.tax_amount) - Number(i.credit_tax)) * 100) / 100,
        bill_amount: bill,
        amount_received: received,
        outstanding: closed ? 0 : outstanding,
        billing_date: i.billing_date?.toISOString() ?? null,
        due_date: istMidnight(dueDay).toISOString(),
        days_overdue: open ? Math.max(0, today - dueDay) : 0,
        paid_at: i.payment_received_at?.toISOString() ?? null,
        state,
        second_copy_on: i.second_copy_on?.toISOString().slice(0, 10) ?? null,
        grn_needed: i.grn_needed,
        grn_no: i.grn_no,
        grn_received_on: i.grn_received_on?.toISOString().slice(0, 10) ?? null,
      });
    }
    const isOpen = (b: BillRow) => b.state === "unpaid" || b.state === "part_paid";
    const pick: Record<BillView, (b: BillRow) => boolean> = {
      collect: isOpen,
      overdue: (b) => isOpen(b) && b.days_overdue > 0,
      paid: (b) => b.state === "paid" || b.state === "closed",
      all: () => true,
    };
    const counts = Object.fromEntries(BILL_VIEWS.map((v) => [v, all.filter(pick[v]).length])) as Record<BillView, number>;
    let bills = all.filter(pick[view]);
    if (view === "collect" || view === "overdue") {
      const when = (b: BillRow) => b.billing_date ?? b.order_date;
      bills = bills.sort((a, b) => when(b).localeCompare(when(a)) || b.order_id - a.order_id);
    } else if (view === "paid") {
      bills = bills.sort((a, b) => (b.paid_at ?? "").localeCompare(a.paid_at ?? ""));
    }
    const outstanding = Math.round(all.filter(isOpen).reduce((s, b) => s + b.outstanding, 0) * 100) / 100;
    const shown = bills.slice(0, 500);
    // One read for the orders of the bills shown.
    const orders = await prisma.order.findMany({
      where: { id: { in: [...new Set(shown.map((b) => b.order_id))] } },
      select: { id: true, status: true, cancelled_at: true, items: true, adjustments: { where: { status: "Approved" } }, invoices: { select: TAG_FIELDS, orderBy: { id: "asc" } } },
    });
    const tags = new Map(orders.map((o) => [o.id, billTags(o)]));
    return res.json({ view, counts, outstanding, bills: shown.map((b) => ({ ...b, bill_tags: tags.get(b.order_id) ?? null })), more: Math.max(0, bills.length - 500) });
  } catch (err) {
    return fail(res, err, "getBills");
  }
};
