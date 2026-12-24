import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { fyOrderWhere } from "../utils/fy";
import { FinanceConflict, lockFinance } from "../utils/finance-guard";
import { authorisedRoom, billingFigures, EPSILON, installedValue } from "../utils/order-billing";
import { orderMoney } from "../utils/order-payments";
import { recomputeOrderStatus } from "../utils/order-derive";
import { businessDaysBetween } from "../utils/order-stage";
import { dateOnly, istDate, listBills, PROMISE_MAX_DAYS, promiseState } from "../utils/bill-followup";
import { delegated } from "../utils/client-owner";
import { serializeDecimals } from "../utils/serialize";
import { objectStore } from "../utils/object-store";
import { cleanFileName, contentDisposition, detectFileType } from "../utils/payment-files";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { billRefusal, raiseBill } from "./orders.controller";

/**
 * The accountant's money in and bills out (owner, 2026-12-22). The two are kept apart:
 *  - Payment Update: a payment is recorded on the order, before or after its bills;
 *  - Bill requests: the accountant asks, the order's CSM sends the bill, the accountant confirms.
 */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const setActor = (tx: Prisma.TransactionClient, id: number) => tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(id)}, true)`;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "Invalid id.");
  return id;
};
const read = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T => {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid input");
  return parsed.data;
};

// ---------------------------------------------------------------------------
// Payment Update
// ---------------------------------------------------------------------------

export const PAYMENT_METHODS = ["Bank transfer", "UPI", "Cash", "Cheque", "Other"] as const;

const MONEY_SELECT = {
  id: true, order_no: true, client_name: true, creator_name: true, created_by: true, status: true, date: true,
  items: { select: { id: true, amount: true, remarks: true, remarks_confirmed: true, adjustment_amount: true, original_amount: true } },
  adjustments: { where: { status: "Approved" as const }, select: { type: true, amount: true, status: true } },
  invoices: { select: { bill_amount: true, amount_received: true } },
  payments: { select: { amount: true, paid_on: true } },
  stores: { select: { store_name: true, installed_at: true } },
} satisfies Prisma.OrderSelect;

type PayState = "none" | "part" | "paid";

/** GET /api/billing/payment-orders?q=&state=all|none|part|paid|advance: orders with installed work, or any order when searched by number, client, store, CSM or bill. */
export const listPaymentOrders = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const like = { contains: q, mode: "insensitive" as const };
    const orders = await prisma.order.findMany({
      where: {
        merged_into_id: null,
        // A typed search looks through every year; the bare list keeps to the one picked.
        ...(q
          ? { OR: [{ order_no: like }, { client_name: like }, { creator_name: like }, { stores: { some: { store_name: like } } }, { invoices: { some: { invoice_no: like } } }] }
          : req.fy ? { AND: [fyOrderWhere(req.fy)] } : {}),
      },
      select: MONEY_SELECT,
      orderBy: [{ date: "desc" }, { id: "desc" }],
    });
    const all = orders.map((o) => {
      const f = billingFigures(o);
      const state: PayState = f.received < EPSILON ? "none" : f.short < EPSILON ? "paid" : "part";
      return {
        id: o.id, order_no: o.order_no, client_name: o.client_name, csm_name: o.creator_name, status: o.status, date: o.date,
        store_count: o.stores.length, stores_installed: o.stores.filter((s) => s.installed_at).length,
        value: f.value, billed: f.billed, paid: f.received, advance: f.advance, balance: f.short, state,
        last_paid_on: o.payments.reduce<Date | null>((m, p) => (!m || p.paid_on > m ? p.paid_on : m), null),
      };
    });
    // An order with no store installed yet is listed only when searched for, or while it holds an
    // advance (owner, 2026-12-24).
    const listed = (r: (typeof all)[number]) => q !== "" || r.stores_installed > 0;
    const is: Record<string, (r: (typeof all)[number]) => boolean> = {
      all: listed,
      none: (r) => listed(r) && r.state === "none",
      part: (r) => listed(r) && r.state === "part",
      paid: (r) => listed(r) && r.state === "paid",
      advance: (r) => r.advance >= EPSILON,
    };
    const state = String(req.query.state ?? "all");
    const rows = all.filter(is[state] ?? is.all);
    const counts = Object.fromEntries(Object.entries(is).map(([k, test]) => [k, all.filter(test).length]));
    return res.json({ orders: rows.slice(0, 300), more: Math.max(0, rows.length - 300), counts });
  } catch (err) {
    return fail(res, err, "listPaymentOrders");
  }
};

async function paymentPicture(orderId: number) {
  const o = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: true,
      adjustments: { where: { status: "Approved" } },
      stores: { select: { id: true, s_no: true, store_name: true, location: true, installed_at: true, invoice_id: true }, orderBy: { s_no: "asc" } },
      invoices: { orderBy: [{ billing_date: "asc" }, { id: "asc" }] },
      payments: { include: { recorder: { select: { id: true, name: true } } }, orderBy: [{ paid_on: "asc" }, { id: "asc" }] },
      followUps: { include: { author: { select: { id: true, name: true, role: true } } }, orderBy: { created_at: "desc" } },
    },
  });
  if (!o) throw new HttpError(404, "Order not found");
  return {
    order: { id: o.id, order_no: o.order_no, client_name: o.client_name, csm_name: o.creator_name, status: o.status, date: o.date },
    stores: o.stores,
    figures: { ...billingFigures(o), installed_value: installedValue(o) },
    bills: o.invoices.map((i) => ({
      id: i.id, invoice_no: i.invoice_no, bill_amount: Number(i.bill_amount), billing_date: i.billing_date, is_cash: i.is_cash,
      received: Number(i.amount_received ?? 0), due: round2(Math.max(0, Number(i.bill_amount) - Number(i.amount_received ?? 0))),
    })),
    payments: o.payments.map((p) => ({
      id: p.id, amount: Number(p.amount), paid_on: p.paid_on, method: p.method, reference: p.reference, note: p.note,
      recorded_by: p.recorder?.name ?? null, created_at: p.created_at,
    })),
    follow_ups: o.followUps,
  };
}

/** GET /api/orders/:id/payments: the order's value, bills, payments and follow-ups in one read. */
export const getOrderPayments = async (req: Request, res: Response) => {
  try {
    return res.json(serializeDecimals(await paymentPicture(idOf(req.params.id))));
  } catch (err) {
    return fail(res, err, "getOrderPayments");
  }
};

const money = z.coerce.number({ invalid_type_error: "Enter an amount." }).finite().positive("Enter an amount above zero.").max(99_999_999).multipleOf(0.01, "Use at most two decimals.");
const paymentBody = z.object({
  amount: money,
  paid_on: z.coerce.date({ invalid_type_error: "Pick the payment date." }).refine((d) => d.getTime() <= Date.now() + 86_400_000, "The payment date cannot be in the future."),
  method: z.enum(PAYMENT_METHODS).nullish(),
  reference: z.string().trim().max(100).nullish(),
  note: z.string().trim().max(500).nullish(),
  /** What the screen showed as received. A second click, or someone else's entry, no longer matches. */
  seen_paid: z.coerce.number().optional(),
});

/** The live figures under the order's lock, with the payments. */
async function lockedOrder(tx: Prisma.TransactionClient, id: number) {
  await lockFinance(tx, id);
  const order = await tx.order.findUnique({
    where: { id },
    include: { items: true, adjustments: { where: { status: "Approved" } }, invoices: { orderBy: [{ billing_date: "asc" }, { id: "asc" }] }, payments: true },
  });
  if (!order) throw new HttpError(404, "Order not found");
  return order;
}

/** POST /api/orders/:id/payments: an advance, a part payment or the full amount. */
export const recordOrderPayment = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const p = read(paymentBody, req.body);
    const user = req.user!;
    const done = await prisma.$transaction(async (tx) => {
      const order = await lockedOrder(tx, id);
      if (order.status === "Completed") throw new HttpError(400, "This order is closed. No payment can be added to it.");
      const f = billingFigures(order);
      if (p.seen_paid !== undefined && Math.abs(p.seen_paid - f.received) >= EPSILON)
        throw new HttpError(409, "A payment was just recorded on this order. Check it before adding another.");
      if (p.amount > f.short + EPSILON)
        throw new HttpError(400, f.short < EPSILON
          ? `The order's ${inr(f.value)} is already received in full.`
          : `Only ${inr(f.short)} of the order's ${inr(f.value)} is still to be received.`);
      await setActor(tx, user.id);
      await tx.orderPayment.create({
        data: { order_id: id, amount: p.amount, paid_on: p.paid_on, method: p.method ?? null, reference: p.reference || null, note: p.note || null, recorded_by: user.id },
      });
      await recomputeOrderStatus(tx, id);
      return { order, short: round2(f.short - p.amount), before: f };
    });
    if (done.order.created_by) {
      const kind = done.order.invoices.length === 0 ? "Advance" : done.short < EPSILON ? "Full payment" : "Part payment";
      await notifyUser(
        done.order.created_by,
        `${kind} received on ${done.order.order_no}`,
        `${inr(p.amount)} received from ${done.order.client_name}. ${done.short < EPSILON ? "Nothing is left to receive." : `${inr(done.short)} is left to receive.`}`,
        done.short < EPSILON ? "success" : "info",
        id,
      ).catch(() => {});
    }
    return res.status(201).json(serializeDecimals(await paymentPicture(id)));
  } catch (err) {
    return fail(res, err, "recordOrderPayment");
  }
};

/** Sets what a bill has received; a bill with nothing on it is unpaid again. */
const setReceived = (tx: Prisma.TransactionClient, invoiceId: number, amount: number, by: number) =>
  tx.invoice.update({
    where: { id: invoiceId },
    data: amount < EPSILON
      ? { amount_received: null, payment_received_at: null, payment_received_by: null }
      : { amount_received: round2(amount), payment_received_by: by },
  });

const moveBody = z.object({
  from_invoice_id: z.number().int().positive(),
  to_invoice_id: z.number().int().positive(),
  amount: money,
});

/** POST /api/orders/:id/payments/move: money put against one bill goes to another of the same order. */
export const moveOrderPayment = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const m = read(moveBody, req.body);
    const user = req.user!;
    await prisma.$transaction(async (tx) => {
      const order = await lockedOrder(tx, id);
      if (order.status === "Completed") throw new HttpError(400, "This order is closed.");
      const from = order.invoices.find((i) => i.id === m.from_invoice_id);
      const to = order.invoices.find((i) => i.id === m.to_invoice_id);
      if (!from || !to || from.id === to.id) throw new HttpError(400, "Pick two different bills of this order.");
      if (m.amount > Number(from.amount_received ?? 0) + EPSILON)
        throw new HttpError(400, `Bill ${from.invoice_no} has only ${inr(Number(from.amount_received ?? 0))} on it.`);
      const room = round2(Number(to.bill_amount) - Number(to.amount_received ?? 0));
      if (m.amount > room + EPSILON) throw new HttpError(400, `Bill ${to.invoice_no} has only ${inr(Math.max(0, room))} left to pay.`);
      await setActor(tx, user.id);
      await setReceived(tx, from.id, Number(from.amount_received) - m.amount, user.id);
      await tx.invoice.update({
        where: { id: to.id },
        data: { amount_received: round2(Number(to.amount_received ?? 0) + m.amount), payment_received_at: to.payment_received_at ?? from.payment_received_at ?? new Date(), payment_received_by: user.id },
      });
      await tx.orderChangeLog.create({
        data: { order_id: id, changed_by: user.id, field_changed: "Payment moved", old_value: `Bill ${from.invoice_no}`, new_value: `${inr(m.amount)} to bill ${to.invoice_no}` },
      });
      await recomputeOrderStatus(tx, id);
    });
    return res.json(serializeDecimals(await paymentPicture(id)));
  } catch (err) {
    return fail(res, err, "moveOrderPayment");
  }
};

const correctBody = z.object({ amount: money, reason: z.string().trim().min(3, "Say why the amount is taken off.").max(400) });

/**
 * POST /api/orders/:id/payments/correct: the admin takes a wrong or returned amount off. It comes
 * out of the advance first, then the newest bill. The payments already recorded are not changed.
 */
export const correctOrderPayment = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const c = read(correctBody, req.body);
    const user = req.user!;
    await prisma.$transaction(async (tx) => {
      const order = await lockedOrder(tx, id);
      if (order.status === "Completed") throw new HttpError(400, "This order is closed.");
      const now = orderMoney(order.payments, order.invoices);
      if (c.amount > now.paid + EPSILON) throw new HttpError(400, `Only ${inr(now.paid)} was received on this order.`);
      await setActor(tx, user.id);
      await tx.orderPayment.create({ data: { order_id: id, amount: -c.amount, paid_on: new Date(), note: `Correction: ${c.reason}`, recorded_by: user.id } });
      let left = round2(c.amount - now.advance);
      for (const inv of [...order.invoices].reverse()) {
        if (left < EPSILON) break;
        const has = Number(inv.amount_received ?? 0);
        const take = Math.min(has, left);
        if (take < EPSILON) continue;
        left = round2(left - take);
        await setReceived(tx, inv.id, has - take, user.id);
      }
      await tx.orderChangeLog.create({
        data: { order_id: id, changed_by: user.id, field_changed: "Payment correction", old_value: inr(now.paid), new_value: `${inr(round2(now.paid - c.amount))} (${c.reason})` },
      });
      await recomputeOrderStatus(tx, id);
    });
    return res.json(serializeDecimals(await paymentPicture(id)));
  } catch (err) {
    return fail(res, err, "correctOrderPayment");
  }
};

// ---------------------------------------------------------------------------
// Bill requests: Accounts asks, the CSM sends the bill, Accounts confirms
// ---------------------------------------------------------------------------

const OPEN: ("REQUESTED" | "SUBMITTED" | "RETURNED")[] = ["REQUESTED", "SUBMITTED", "RETURNED"];
const REMIND_GAP_MS = 60 * 60 * 1000;
export const BILL_FILE_MAX = 5 * 1024 * 1024;

const requestInclude = {
  order: {
    select: {
      id: true, order_no: true, client_name: true, client_id: true, status: true, created_by: true, creator_name: true,
      advance_limit: true, cash_review_at: true, cash_reviewed_by: true,
      items: true,
      adjustments: { where: { status: "Approved" as const } },
      stores: { select: { id: true, s_no: true, store_name: true, location: true, installed_at: true, invoice_id: true }, orderBy: { s_no: "asc" as const } },
      invoices: { select: { id: true, bill_amount: true, amount_received: true } },
    },
  },
  csm: { select: { id: true, name: true } },
  asker: { select: { id: true, name: true } },
  invoice: { select: { id: true, invoice_no: true } },
} satisfies Prisma.BillRequestInclude;
type RequestRow = Prisma.BillRequestGetPayload<{ include: typeof requestInclude }>;

function requestOut(r: RequestRow) {
  const { order } = r;
  return {
    id: r.id, status: r.status, order_id: order.id, order_no: order.order_no, client_name: order.client_name,
    csm_id: r.csm_id, csm_name: r.csm?.name ?? order.creator_name, asked_by: r.asker?.name ?? null, asked_note: r.asked_note,
    created_at: r.created_at, submitted_at: r.submitted_at, decided_at: r.decided_at, return_reason: r.return_reason,
    invoice_no: r.invoice_no, bill_amount: r.bill_amount == null ? null : Number(r.bill_amount), billing_date: r.billing_date, store_ids: r.store_ids,
    file_name: r.file_name, file_size: r.file_size, invoice: r.invoice,
    reminded_at: r.reminded_at, remind_count: r.remind_count, expected_on: dateOnly(r.expected_on), delay_reason: r.delay_reason,
    promise_missed: (r.status === "REQUESTED" || r.status === "RETURNED") && promiseState(r.expected_on, new Date()) === "missed",
    days_waiting: businessDaysBetween(r.created_at, r.decided_at ?? new Date()),
    order_value: billingFigures(order).value,
    can_bill_now: authorisedRoom(order),
    stores: order.stores.map((s) => ({ ...s, installed_at: s.installed_at?.toISOString() ?? null })),
  };
}

const askBody = z.object({
  order_ids: z.array(z.number().int().positive()).min(1, "Pick at least one order.").max(200),
  note: z.string().trim().max(500).nullish(),
});

/**
 * POST /api/billing/requests: asks each order's CSM for its bill. An order already asked for is
 * reminded instead, at most once an hour.
 */
export const askForBills = async (req: Request, res: Response) => {
  try {
    const { order_ids, note } = read(askBody, req.body);
    const user = req.user!;
    const orders = await prisma.order.findMany({
      where: { id: { in: [...new Set(order_ids)] } },
      include: {
        items: true, adjustments: { where: { status: "Approved" } }, invoices: true,
        stores: { select: { id: true, installed_at: true } },
        creator: { select: { id: true, is_active: true } },
        billRequests: { where: { status: { in: OPEN } } },
      },
    });
    const out = { asked: 0, reminded: 0, skipped_recent: 0, already_sent: 0, no_csm: [] as string[], nothing_to_bill: [] as string[] };
    const now = new Date();
    for (const o of orders) {
      if (!o.creator?.is_active) { out.no_csm.push(o.order_no); continue; }
      const open = o.billRequests[0];
      if (open?.status === "SUBMITTED") { out.already_sent++; continue; }
      if (open) {
        // Taken in one write, so two clicks remind once.
        const { count } = await prisma.order.updateMany({
          where: { id: o.id, OR: [{ invoice_reminded_at: null }, { invoice_reminded_at: { lt: new Date(now.getTime() - REMIND_GAP_MS) } }] },
          data: { invoice_reminded_at: now },
        });
        if (!count) { out.skipped_recent++; continue; }
        await prisma.billRequest.updateMany({ where: { id: open.id }, data: { reminded_at: now, remind_count: { increment: 1 } } });
        await notifyUser(o.creator.id, `Reminder: bill needed for ${o.order_no}`, `${user.name} (Accounts) is waiting for the bill of ${o.order_no} (${o.client_name}).`, "warning", o.id, `bill-requests/open/${o.id}`);
        out.reminded++;
        continue;
      }
      if (authorisedRoom(o) < EPSILON) { out.nothing_to_bill.push(o.order_no); continue; }
      try {
        await prisma.$transaction(async (tx) => {
          await setActor(tx, user.id);
          await tx.billRequest.create({ data: { order_id: o.id, csm_id: o.creator!.id, asked_by: user.id, asked_note: note || null } });
          await tx.order.update({ where: { id: o.id }, data: { invoice_reminded_at: now } });
        });
      } catch (err: any) {
        // Someone else asked at the same moment (BillRequest_one_open_key).
        if (err?.code === "P2002") { out.skipped_recent++; continue; }
        throw err;
      }
      await notifyUser(o.creator.id, `Bill needed for ${o.order_no}`, `${user.name} (Accounts) asks for the bill of ${o.order_no} (${o.client_name}).${note ? ` Note: ${note}` : ""}`, "warning", o.id, `bill-requests/open/${o.id}`);
      out.asked++;
    }
    return res.status(201).json(out);
  } catch (err) {
    return fail(res, err, "askForBills");
  }
};

const remindBody = z.object({ ids: z.array(z.number().int().positive()).min(1, "Pick at least one bill.").max(300).optional() });

/**
 * POST /api/billing/requests/remind: one reminder per CSM, listing every bill they owe. With no
 * `ids` it reminds every CSM, leaving out bills whose promised date has not passed. A bill is
 * reminded at most once an hour.
 */
export const remindCsms = async (req: Request, res: Response) => {
  try {
    const { ids } = read(remindBody, req.body);
    const now = new Date();
    const rows = await prisma.billRequest.findMany({
      where: { status: { in: ["REQUESTED", "RETURNED"] }, ...(ids ? { id: { in: ids } } : {}) },
      select: { id: true, order_id: true, csm_id: true, expected_on: true, csm: { select: { is_active: true } }, order: { select: { order_no: true, client_name: true } } },
      orderBy: { created_at: "asc" },
    });
    const out = { reminded: 0, csms: 0, skipped_recent: 0, promised: 0, no_csm: [] as string[] };
    const byCsm = new Map<number, (typeof rows)[number][]>();
    for (const r of rows) {
      if (!r.csm_id || !r.csm?.is_active) { out.no_csm.push(r.order.order_no); continue; }
      if (!ids && promiseState(r.expected_on, now) === "waiting") { out.promised++; continue; }
      // Taken in one write, so two clicks remind once.
      const { count } = await prisma.order.updateMany({
        where: { id: r.order_id, OR: [{ invoice_reminded_at: null }, { invoice_reminded_at: { lt: new Date(now.getTime() - REMIND_GAP_MS) } }] },
        data: { invoice_reminded_at: now },
      });
      if (!count) { out.skipped_recent++; continue; }
      byCsm.set(r.csm_id, [...(byCsm.get(r.csm_id) ?? []), r]);
    }
    for (const [csmId, bills] of byCsm) {
      const n = bills.length;
      await notifyUser(
        csmId,
        n === 1 ? `Reminder: bill needed for ${bills[0].order.order_no}` : `Reminder: ${n} bills needed`,
        `${req.user!.name} (Accounts) is waiting for ${listBills(bills.map((b) => b.order))}. Send ${n === 1 ? "it" : "them"}, or say when ${n === 1 ? "it" : "they"} will come.`,
        "warning",
        n === 1 ? bills[0].order_id : null,
        n === 1 ? `bill-requests/open/${bills[0].order_id}` : "bill-requests",
      );
      await prisma.billRequest.updateMany({ where: { id: { in: bills.map((b) => b.id) } }, data: { reminded_at: now, remind_count: { increment: 1 } } });
      out.reminded += n;
      out.csms++;
    }
    return res.json(out);
  } catch (err) {
    return fail(res, err, "remindCsms");
  }
};

const promiseBody = z.object({
  expected_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date the bill will come.").refine((s) => dateOnly(new Date(`${s}T00:00:00Z`).getTime() ? new Date(`${s}T00:00:00Z`) : null) === s, "Pick a real date."),
  reason: z.string().trim().min(3, "Say why the bill is not ready.").max(300),
});

/** POST /api/billing/requests/:id/promise: the CSM says when the bill will come, and why not now. */
export const promiseBill = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await requestForCsm(idOf(req.params.id), user);
    const { expected_on, reason } = read(promiseBody, req.body);
    const now = new Date();
    if (expected_on < istDate(now)) throw new HttpError(400, "That date has passed.");
    if (expected_on > istDate(new Date(now.getTime() + PROMISE_MAX_DAYS * 86_400_000))) throw new HttpError(400, `Pick a date within ${PROMISE_MAX_DAYS} days.`);
    await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.billRequest.updateMany({
        where: { id: r.id, status: { in: ["REQUESTED", "RETURNED"] } },
        data: { expected_on: new Date(`${expected_on}T00:00:00Z`), delay_reason: reason },
      });
      if (!count) throw new HttpError(409, "This bill was already sent, or is no longer needed.");
    });
    const on = new Date(`${expected_on}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    await notifyRole("ACCOUNTS", `Bill for ${r.order.order_no} expected ${on}`, `${user.name}: ${reason} (${r.order.client_name})`, "info", r.order_id, `bill-requests/open/${r.order_id}`).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "promiseBill");
  }
};

/**
 * GET /api/billing/requests?view=open|submitted|done: a CSM sees their own and those of clients
 * whose bills they back up, Accounts and the Admin all.
 */
export const listBillRequests = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    let mine: Prisma.BillRequestWhereInput = {};
    if (user.role === "CSM") {
      // The same clients `delegated` lets them answer for.
      const clients = await prisma.client.findMany({
        where: { OR: [{ csm_user_id: user.id }, { is_active: true, backup_csm_user_id: user.id, backup_finance: true }] },
        select: { id: true },
      });
      mine = { OR: [{ csm_id: user.id }, { order: { client_id: { in: clients.map((c) => c.id) } } }] };
    }
    const by: Record<string, Prisma.BillRequestWhereInput> = {
      open: { status: { in: ["REQUESTED", "RETURNED"] } },
      submitted: { status: "SUBMITTED" },
      done: { status: { in: ["CONFIRMED", "CANCELLED"] } },
    };
    const view = String(req.query.view ?? "open");
    const [rows, open, submitted, done] = await Promise.all([
      prisma.billRequest.findMany({ where: { AND: [mine, by[view] ?? by.open] }, include: requestInclude, orderBy: { created_at: view === "done" ? "desc" : "asc" }, take: 300 }),
      ...["open", "submitted", "done"].map((v) => prisma.billRequest.count({ where: { AND: [mine, by[v]] } })),
    ]);
    return res.json({ requests: rows.map(requestOut), counts: { open, submitted, done } });
  } catch (err) {
    return fail(res, err, "listBillRequests");
  }
};

/** The request, if this person may answer it: the order's CSM or the client's financial backup. */
async function requestForCsm(id: number, user: { id: number; role: string }) {
  const r = await prisma.billRequest.findUnique({ where: { id }, include: requestInclude });
  if (!r) throw new HttpError(404, "Bill request not found.");
  if (user.role === "CSM" && r.csm_id !== user.id && !(await delegated(prisma, r.order.client_id, user.id, "backup_finance")))
    throw new HttpError(404, "Bill request not found.");
  return r;
}

/** POST /api/billing/requests/:id/file?name=: the bill itself, as the request body. */
export const uploadBillFile = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const user = req.user!;
    const r = await requestForCsm(idOf(req.params.id), user);
    if (r.status !== "REQUESTED" && r.status !== "RETURNED") throw new HttpError(409, "This bill was already sent.");
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, "Choose the bill to attach.");
    const mime = detectFileType(data);
    if (!mime) throw new HttpError(415, "Only photos (JPG, PNG, WEBP, HEIC) and PDF files can be attached.");
    const name = cleanFileName(req.query.name);
    if (objectStore) {
      const key = `bills/${r.id}/${randomUUID()}`;
      await objectStore.put(key, data, mime);
      stored = key;
    }
    const old = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const before = await tx.billRequestFile.findUnique({ where: { request_id: r.id }, select: { storage_key: true } });
      const { count } = await tx.billRequest.updateMany({
        where: { id: r.id, status: { in: ["REQUESTED", "RETURNED"] } },
        data: { file_name: name, file_mime: mime, file_size: data.length },
      });
      if (!count) throw new HttpError(409, "This bill was already sent.");
      const row = stored ? { storage: "r2", storage_key: stored, data: null } : { storage: "db", storage_key: null, data };
      await tx.billRequestFile.upsert({ where: { request_id: r.id }, create: { request_id: r.id, ...row }, update: row });
      return before?.storage_key ?? null;
    });
    if (old && objectStore) await objectStore.remove(old).catch(() => {});
    return res.status(201).json({ file_name: name, file_size: data.length });
  } catch (err) {
    if (stored && objectStore) await objectStore.remove(stored).catch(() => {});
    return fail(res, err, "uploadBillFile");
  }
};

/** GET /api/billing/requests/:id/file */
export const getBillFile = async (req: Request, res: Response) => {
  try {
    const r = await requestForCsm(idOf(req.params.id), req.user!);
    const file = await prisma.billRequestFile.findUnique({ where: { request_id: r.id } });
    const data = file?.data ? Buffer.from(file.data) : file?.storage_key ? await objectStore?.get(file.storage_key) : null;
    if (!data) throw new HttpError(404, "File not found");
    res.setHeader("Content-Type", r.file_mime ?? "application/octet-stream");
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", contentDisposition(r.file_name ?? "bill", req.query.download === "1"));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err, "getBillFile");
  }
};

const submitBody = z.object({
  invoice_no: z.string().trim().min(1, "Enter the bill number.").max(50),
  bill_amount: money,
  billing_date: z.coerce.date({ invalid_type_error: "Pick the bill date." }).refine((d) => d.getTime() <= Date.now() + 86_400_000, "The bill date cannot be in the future."),
  store_ids: z.array(z.number().int().positive()).max(500).default([]),
});

/** POST /api/billing/requests/:id/submit: the CSM's bill goes to Accounts to confirm. */
export const submitBill = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await requestForCsm(idOf(req.params.id), user);
    const b = read(submitBody, req.body);
    if (!r.file_name) throw new HttpError(400, "Attach the bill first.");
    const known = new Set(r.order.stores.map((s) => s.id));
    if (b.store_ids.some((s) => !known.has(s))) throw new HttpError(400, "One of those stores is not on this order.");
    const room = authorisedRoom(r.order);
    if (b.bill_amount > room + EPSILON) throw new HttpError(400, `Only ${inr(room)} may be billed on this order now.`);
    await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.billRequest.updateMany({
        where: { id: r.id, status: { in: ["REQUESTED", "RETURNED"] } },
        data: { ...b, status: "SUBMITTED", submitted_at: new Date(), return_reason: null },
      });
      if (!count) throw new HttpError(409, "This bill was already sent.");
    });
    await notifyRole("ACCOUNTS", `Bill to confirm: ${r.order.order_no}`, `${user.name} sent bill ${b.invoice_no} for ${inr(b.bill_amount)} (${r.order.client_name}).`, "info", r.order_id, `bill-requests/submitted/${r.order_id}`).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "submitBill");
  }
};

/** POST /api/billing/requests/:id/confirm: the bill is raised on the order as the CSM sent it. */
export const confirmBill = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await requestForCsm(idOf(req.params.id), user);
    if (r.status !== "SUBMITTED" || !r.invoice_no || r.bill_amount == null || !r.billing_date) throw new HttpError(409, "This bill is not waiting to be confirmed.");
    const invoice = await raiseBill(
      r.order_id,
      { invoice_no: r.invoice_no, bill_amount: Number(r.bill_amount), billing_date: r.billing_date, store_ids: r.store_ids },
      user,
      async (tx, invoiceId) => {
        const { count } = await tx.billRequest.updateMany({
          // The bill as it was read above: one sent back and sent again meanwhile is not this one.
          where: { id: r.id, status: "SUBMITTED", updated_at: r.updated_at },
          data: { status: "CONFIRMED", decided_by: user.id, decided_at: new Date(), invoice_id: invoiceId },
        });
        if (!count) throw new FinanceConflict("This bill was just changed. Reload and check it again.");
      },
    );
    return res.status(201).json(serializeDecimals(invoice));
  } catch (err) {
    const refused = billRefusal(err);
    if (refused) return res.status(refused.status).json({ message: refused.message });
    return fail(res, err, "confirmBill");
  }
};

const reasonBody = z.object({ reason: z.string().trim().min(3, "Say what needs to change.").max(500) });

/** POST /api/billing/requests/:id/return (needs a reason) and /cancel. */
export const settleBillRequest = (to: "RETURNED" | "CANCELLED") => async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const reason = to === "RETURNED" ? read(reasonBody, req.body).reason : null;
    const r = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.billRequest.updateMany({
        where: { id, status: to === "RETURNED" ? "SUBMITTED" : { in: OPEN } },
        data: to === "RETURNED" ? { status: to, return_reason: reason, returned_at: new Date(), expected_on: null, delay_reason: null } : { status: to, decided_by: user.id, decided_at: new Date() },
      });
      if (!count) throw new HttpError(409, "This request is gone or already decided.");
      return tx.billRequest.findUniqueOrThrow({ where: { id }, include: { order: { select: { order_no: true } } } });
    });
    if (r.csm_id)
      await notifyUser(
        r.csm_id,
        to === "RETURNED" ? `Bill sent back: ${r.order.order_no}` : `Bill no longer needed: ${r.order.order_no}`,
        to === "RETURNED" ? `${user.name}: ${reason}` : `${user.name} withdrew the request.`,
        to === "RETURNED" ? "warning" : "info",
        r.order_id,
        `bill-requests/open/${r.order_id}`,
      ).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "settleBillRequest");
  }
};

/** For the accountant's dashboard: what is held as advance, and the bills CSMs still owe. */
export async function accountsExtras(now = new Date()) {
  const [open, withMoney] = await Promise.all([
    prisma.billRequest.findMany({
      where: { status: { in: OPEN } },
      select: { status: true, created_at: true, submitted_at: true, csm_id: true, csm: { select: { name: true } } },
    }),
    prisma.order.findMany({
      where: { payments: { some: {} }, status: { not: "Completed" } },
      select: { id: true, order_no: true, client_name: true, creator_name: true, invoices: { select: { amount_received: true } }, payments: { select: { amount: true, paid_on: true } } },
    }),
  ]);
  const advances = withMoney
    .map((o) => ({ id: o.id, order_no: o.order_no, client_name: o.client_name, csm_name: o.creator_name, amount: orderMoney(o.payments, o.invoices).advance, paid_on: o.payments.reduce((m, p) => (p.paid_on > m ? p.paid_on : m), o.payments[0].paid_on) }))
    .filter((a) => a.amount >= EPSILON)
    .sort((a, b) => b.amount - a.amount);
  const csms = new Map<number, { csm_id: number; csm_name: string; count: number; oldest_days: number }>();
  for (const r of open) {
    if (r.status === "SUBMITTED" || !r.csm_id) continue;
    const c = csms.get(r.csm_id) ?? { csm_id: r.csm_id, csm_name: r.csm?.name ?? "", count: 0, oldest_days: 0 };
    c.count++;
    c.oldest_days = Math.max(c.oldest_days, businessDaysBetween(r.created_at, now));
    csms.set(r.csm_id, c);
  }
  return {
    advances,
    waiting_on_csm: [...csms.values()].sort((a, b) => b.oldest_days - a.oldest_days || b.count - a.count),
    to_confirm: open.filter((r) => r.status === "SUBMITTED").length,
  };
}
