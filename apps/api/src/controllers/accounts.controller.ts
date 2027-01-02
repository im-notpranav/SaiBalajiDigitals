import { csmFilter, isTheirs } from "../utils/csm-cover";
import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import type { BillRequestStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { fyOrderWhere, type Fy } from "../utils/fy";
import { FinanceConflict, lockFinance } from "../utils/finance-guard";
import { authorisedRoom, billingFigures, billPayable, billTotal, CREDIT_FIELDS, EPSILON, installedValue } from "../utils/order-billing";
import { orderMoney } from "../utils/order-payments";
import { recomputeOrderStatus } from "../utils/order-derive";
import { businessDaysBetween } from "../utils/order-stage";
import { NOT_CANCELLED } from "../utils/order-status";
import { billAskBlocker, isNotBilled, listBills } from "../utils/bill-followup";
import { cashContactOf, cashContactsFor, notBilledNames } from "../utils/cash-customer";
import { isNoBill } from "../utils/cash-bill";
import { clientsByShortName, shortNames } from "../utils/client-short-names";
import { delegated } from "../utils/client-owner";
import { serializeDecimals } from "../utils/serialize";
import { objectStore } from "../utils/object-store";
import { cleanFileName, contentDisposition, detectFileType } from "../utils/payment-files";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { receiptAddresses, sendReceipt } from "../services/email/client-money";
import { billTags, TAG_FIELDS } from "../utils/bill-tags";
import { csmBillScope, toBillRows } from "./billing.controller";
import { billRefusal, raiseBill } from "./orders.controller";

/**
 * The accountant's money in and bills out (owner, 2026-12-22). The two are kept apart:
 *  - Payment Update: a payment is recorded on the order, before or after its bills;
 *  - Bill requests: the order's CSM asks for the bill, the accountant makes it (2026-12-24).
 */

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
export const setActor = (tx: Prisma.TransactionClient, id: number) => tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(id)}, true)`;

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
export const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
export const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "Invalid id.");
  return id;
};
export const read = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T => {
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
  advance_limit: true, cash_review_at: true, cash_reviewed_by: true, invoice_reminded_at: true,
  creator: { select: { is_active: true } },
  billRequests: { where: { status: { in: ["REQUESTED", "SUBMITTED", "RETURNED"] as BillRequestStatus[] } }, select: { id: true }, take: 1 },
  items: { select: { id: true, redo_of_id: true, redo_kind: true, redo_state: true, is_transport: true, order_store_id: true, installed_at: true, amount: true, remarks: true, remarks_confirmed: true, adjustment_amount: true, original_amount: true } },
  adjustments: { where: { status: "Approved" as const }, select: { type: true, amount: true, status: true, order_store_id: true } },
  cancelled_at: true,
  invoices: { select: { ...TAG_FIELDS, amount_received: true } },
  payments: { select: { amount: true, paid_on: true } },
  stores: { select: { id: true, store_name: true, installed_at: true } },
} satisfies Prisma.OrderSelect;

type PayState = "none" | "part" | "paid";

/** GET /api/billing/payment-orders?q=&state=all|none|part|paid|advance|unasked: orders with installed work, or any order when searched by number, client, store, CSM or bill. */
export const listPaymentOrders = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const like = { contains: q, mode: "insensitive" as const };
    const notBilled = await notBilledNames();
    const byShort = await clientsByShortName(q);
    const orders = await prisma.order.findMany({
      where: {
        merged_into_id: null,
        // No money is due on a cancelled order. All Orders still finds it.
        ...NOT_CANCELLED,
        // A typed search looks through every year; the bare list keeps to the one picked.
        ...(q
          ? { OR: [{ order_no: like }, { client_name: like }, { client_name: { in: byShort } }, { creator_name: like }, { stores: { some: { store_name: like } } }, { invoices: { some: { invoice_no: like } } }, { cashCustomer: { OR: [{ name: like }, { phone: like }] } }] }
          : req.fy ? { AND: [fyOrderWhere(req.fy)] } : {}),
      },
      select: MONEY_SELECT,
      orderBy: [{ date: "desc" }, { id: "desc" }],
    });
    const contacts = await cashContactsFor(orders);
    const all = orders.map((o) => {
      const f = billingFigures(o);
      const state: PayState = f.received < EPSILON ? "none" : f.short < EPSILON ? "paid" : "part";
      // Installed work with no bill: asked for by the CSM, or not yet (2026-12-24).
      const billable = billAskBlocker(o, notBilled.has(o.client_name.toLowerCase())) === null;
      return {
        id: o.id, order_no: o.order_no, client_name: o.client_name, csm_name: o.creator_name, status: o.status, date: o.date,
        lines_installed: o.items.filter((i) => i.installed_at).length, line_count: o.items.length,
        bill_state: !billable ? null : o.billRequests.length ? ("requested" as const) : ("not_requested" as const),
        can_remind: billable && !o.billRequests.length && !!o.created_by && !!o.creator?.is_active,
        reminded_at: o.invoice_reminded_at,
        store_count: o.stores.length, stores_installed: o.stores.filter((s) => s.installed_at).length,
        bill_tags: billTags(o),
        value: f.value, billed: f.billed, paid: f.received, advance: f.advance, balance: f.short, state,
        cash_contact: contacts.get(o.id) ?? null,
        not_billed: notBilled.has(o.client_name.toLowerCase()),
        last_paid_on: o.payments.reduce<Date | null>((m, p) => (!m || p.paid_on > m ? p.paid_on : m), null),
      };
    });
    // An order with nothing installed yet is listed only when searched for, or while it holds an
    // advance (owner, 2026-12-24). A cash customer's or No Bill client's is listed from the day it is made (2026-12-29).
    const listed = (r: (typeof all)[number]) => q !== "" || (r.not_billed && r.value >= EPSILON) || r.stores_installed > 0 || r.lines_installed > 0;
    const is: Record<string, (r: (typeof all)[number]) => boolean> = {
      all: listed,
      none: (r) => listed(r) && r.state === "none",
      part: (r) => listed(r) && r.state === "part",
      paid: (r) => listed(r) && r.state === "paid",
      advance: (r) => r.advance >= EPSILON,
      unasked: (r) => r.bill_state === "not_requested",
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
    order: { id: o.id, order_no: o.order_no, client_name: o.client_name, csm_name: o.creator_name, status: o.status, date: o.date, cash_contact: await cashContactOf(o), not_billed: await isNotBilled(o.client_name) },
    stores: o.stores,
    figures: { ...billingFigures(o), installed_value: installedValue(o) },
    bills: o.invoices.map((i) => ({
      id: i.id, invoice_no: i.invoice_no, bill_amount: Number(i.bill_amount), tax_amount: Number(i.tax_amount), total: billTotal(i), billing_date: i.billing_date, is_cash: i.is_cash && !isNoBill(i), no_bill: isNoBill(i),
      received: Number(i.amount_received ?? 0), due: round2(Math.max(0, billPayable(i) - Number(i.amount_received ?? 0))),
      credited: round2(Number(i.credit_amount) + Number(i.credit_tax)),
    })),
    payments: o.payments.map((p) => ({
      id: p.id, amount: Number(p.amount), paid_on: p.paid_on, method: p.method, reference: p.reference, note: p.note,
      recorded_by: p.recorder?.name ?? null, created_at: p.created_at,
    })),
    follow_ups: o.followUps,
    /** Where a payment's receipt goes; null when the client gets none. */
    receipt_to: (await receiptAddresses([o])).get(o.id) ?? null,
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

export const money = z.coerce.number({ invalid_type_error: "Enter an amount." }).finite().positive("Enter an amount above zero.").max(99_999_999).multipleOf(0.01, "Use at most two decimals.");
export const paidOn = z.coerce.date({ invalid_type_error: "Pick the payment date." }).refine((d) => d.getTime() <= Date.now() + 86_400_000, "The payment date cannot be in the future.");
const paymentBody = z.object({
  amount: money,
  paid_on: paidOn,
  method: z.enum(PAYMENT_METHODS).nullish(),
  reference: z.string().trim().max(100).nullish(),
  note: z.string().trim().max(500).nullish(),
  /** What the screen showed as received. A second click, or someone else's entry, no longer matches. */
  seen_paid: z.coerce.number().optional(),
  /** Email the client a receipt. */
  receipt: z.boolean().default(false),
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

export interface Payment {
  amount: number;
  paid_on: Date;
  method?: string | null;
  reference?: string | null;
  note?: string | null;
  seen_paid?: number;
  /** The bill it pays. Left out, it goes to the oldest unpaid bill, or waits as an advance. */
  invoice_id?: number | null;
}

/** Why this much cannot be received on the order now, or null. One rule for Accounts and for a CSM's claim. */
export function paymentProblem(order: Omit<Parameters<typeof billingFigures>[0], "invoices"> & { status: string; invoices: { id: number; invoice_no: string; bill_amount: unknown; tax_amount: unknown; credit_amount: unknown; credit_tax: unknown; rebill_amount: unknown; amount_received: unknown }[] }, p: Pick<Payment, "amount" | "invoice_id">): string | null {
  if (order.status === "Completed") return "This order is closed. No payment can be added to it.";
  const f = billingFigures(order);
  if (p.amount > f.short + EPSILON)
    return f.short < EPSILON
      ? `The order's ${inr(round2(f.value + f.tax - f.credited))} is already received in full.`
      : `Only ${inr(f.short)} of the order's ${inr(round2(f.value + f.tax - f.credited))} is still to be received${f.tax ? ", tax included" : ""}.`;
  if (!p.invoice_id) return null;
  const bill = order.invoices.find((i) => i.id === p.invoice_id);
  if (!bill) return "That bill is not on this order.";
  const due = round2(billPayable(bill) - Number(bill.amount_received ?? 0));
  if (p.amount <= due + EPSILON) return null;
  return due < EPSILON ? `Bill ${bill.invoice_no} is already paid in full.` : `Only ${inr(due)} is left to pay on bill ${bill.invoice_no}.`;
}

/** Records a payment inside the caller's transaction: checked under the order's lock, then its bills and status follow. */
export async function takePayment(tx: Prisma.TransactionClient, id: number, p: Payment, userId: number) {
  const order = await lockedOrder(tx, id);
  const f = billingFigures(order);
  if (order.status !== "Completed" && p.seen_paid !== undefined && Math.abs(p.seen_paid - f.received) >= EPSILON)
    throw new HttpError(409, "A payment was just recorded on this order. Check it before adding another.");
  const problem = paymentProblem(order, p);
  if (problem) throw new HttpError(400, problem);
  await setActor(tx, userId);
  const payment = await tx.orderPayment.create({
    data: { order_id: id, amount: p.amount, paid_on: p.paid_on, method: p.method ?? null, reference: p.reference || null, note: p.note || null, recorded_by: userId },
  });
  if (p.invoice_id) {
    const bill = order.invoices.find((i) => i.id === p.invoice_id)!;
    await tx.invoice.update({
      where: { id: bill.id },
      data: { amount_received: round2(Number(bill.amount_received ?? 0) + p.amount), payment_received_at: p.paid_on, payment_received_by: userId },
    });
  }
  await recomputeOrderStatus(tx, id);
  return { order, payment, short: round2(f.short - p.amount) };
}

/** POST /api/orders/:id/payments: an advance, a part payment or the full amount. */
export const recordOrderPayment = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const p = read(paymentBody, req.body);
    const user = req.user!;
    const done = await prisma.$transaction((tx) => takePayment(tx, id, p, user.id));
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
    const receipt_sent = p.receipt ? await sendReceipt(done.payment.id, user.id) : null;
    return res.status(201).json(serializeDecimals({ ...(await paymentPicture(id)), receipt_sent }));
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
      const room = round2(billPayable(to) - Number(to.amount_received ?? 0));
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
// Bill requests (owner, 2026-12-24): the CSM asks once a line is installed, Accounts makes the bill
// ---------------------------------------------------------------------------

/** SUBMITTED and RETURNED belong to the flow before 2026-12-24; a row still in them is open too. */
export const OPEN: ("REQUESTED" | "SUBMITTED" | "RETURNED")[] = ["REQUESTED", "SUBMITTED", "RETURNED"];
const REMIND_GAP_MS = 60 * 60 * 1000;
export const BILL_FILE_MAX = 5 * 1024 * 1024;

/** A paper as listed: never its bytes. */
export const PAPER_SELECT = { id: true, kind: true, file_name: true, mime: true, size_bytes: true, created_at: true } satisfies Prisma.BillRequestAttachmentSelect;

const requestInclude = {
  order: {
    select: {
      id: true, order_no: true, client_name: true, client_id: true, status: true, created_by: true, creator_name: true,
      advance_limit: true, cash_review_at: true, cash_reviewed_by: true,
      items: true,
      adjustments: { where: { status: "Approved" as const } },
      stores: { select: { id: true, s_no: true, store_name: true, location: true, installed_at: true, invoice_id: true }, orderBy: { s_no: "asc" as const } },
      cancelled_at: true,
      invoices: { select: { id: true, ...TAG_FIELDS, amount_received: true } },
    },
  },
  csm: { select: { id: true, name: true } },
  asker: { select: { id: true, name: true } },
  invoice: { select: { id: true, invoice_no: true } },
  attachments: { select: PAPER_SELECT, orderBy: { id: "asc" as const } },
} satisfies Prisma.BillRequestInclude;
type RequestRow = Prisma.BillRequestGetPayload<{ include: typeof requestInclude }>;

function requestOut(r: RequestRow) {
  const { order } = r;
  return {
    id: r.id, status: r.status, order_id: order.id, order_no: order.order_no, client_name: order.client_name,
    csm_id: r.csm_id, csm_name: r.csm?.name ?? order.creator_name, asked_by: r.asker?.name ?? null, asked_note: r.asked_note,
    created_at: r.created_at, decided_at: r.decided_at, return_reason: r.return_reason,
    invoice_no: r.invoice_no, bill_amount: r.bill_amount == null ? null : Number(r.bill_amount), tax_amount: r.tax_amount == null ? null : Number(r.tax_amount), billing_date: r.billing_date, store_ids: r.store_ids,
    file_name: r.file_name, file_size: r.file_size, invoice: r.invoice, papers: r.attachments,
    days_waiting: businessDaysBetween(r.created_at, r.decided_at ?? new Date()),
    order_value: billingFigures(order).value,
    bill_tags: billTags(order),
    can_bill_now: authorisedRoom(order),
    lines_installed: order.items.filter((i) => i.installed_at).length,
    line_count: order.items.length,
    stores: order.stores.map((s) => ({ ...s, installed_at: s.installed_at?.toISOString() ?? null })),
  };
}

const askBody = z.object({
  order_id: z.number().int().positive(),
  note: z.string().trim().max(500).nullish(),
});

/** POST /api/billing/requests {order_id, note?}: the CSM asks Accounts for the bill of what is installed. */
export const requestBill = async (req: Request, res: Response) => {
  try {
    const { order_id, note } = read(askBody, req.body);
    const user = req.user!;
    const o = await prisma.order.findUnique({
      where: { id: order_id },
      include: {
        items: true, adjustments: { where: { status: "Approved" } }, invoices: true,
        stores: { select: { id: true, installed_at: true } },
        billRequests: { where: { status: { in: OPEN } }, select: { id: true } },
      },
    });
    if (!o) throw new HttpError(404, "Order not found.");
    if (user.role === "CSM" && !isTheirs(o.created_by, user.id) && !(await delegated(prisma, o.client_id, user.id, "backup_finance")))
      throw new HttpError(403, "Only the order's CSM can ask for its bill.");
    if (o.billRequests.length) throw new HttpError(409, "The bill is already requested. Accounts has it.");
    const blocker = billAskBlocker(o, await isNotBilled(o.client_name));
    if (blocker) throw new HttpError(400, blocker);
    const row = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      return tx.billRequest.create({ data: { order_id, csm_id: o.created_by ?? user.id, asked_by: user.id, asked_note: note || null } });
    }).catch((err: any) => {
      // Asked twice at the same moment (BillRequest_one_open_key).
      if (err?.code === "P2002") throw new HttpError(409, "The bill is already requested. Accounts has it.");
      throw err;
    });
    const short = await shortNames();
    await notifyRole("ACCOUNTS", `Bill requested: ${o.order_no}`, `${user.name} asks for the bill of ${o.order_no} (${short(o.client_name)}). ${inr(authorisedRoom(o))} can be billed now.${note ? ` Note: ${note}` : ""}`, "info", o.id, `bill-requests/open/${o.id}`).catch(() => {});
    return res.status(201).json({ id: row.id });
  } catch (err) {
    return fail(res, err, "requestBill");
  }
};

const remindBody = z.object({ order_ids: z.array(z.number().int().positive()).min(1, "Pick at least one order.").max(500).optional() });

/**
 * POST /api/billing/remind {order_ids?}: Accounts reminds CSMs to ask for their bills, one note
 * each covering all their orders. With no `order_ids`, every order whose bill is not asked for.
 * An order is reminded at most once an hour.
 */
export const remindCsms = async (req: Request, res: Response) => {
  try {
    const { order_ids } = read(remindBody, req.body);
    const now = new Date();
    const rows = (await toBillRows(order_ids ? null : req.fy, now, order_ids ? { id: { in: order_ids } } : {})).filter((r) => !r.cash_review);
    const out = { reminded: 0, csms: 0, skipped_recent: 0, already_requested: 0, no_csm: [] as string[] };
    const byCsm = new Map<number, typeof rows>();
    for (const r of rows) {
      if (r.request_id) { out.already_requested++; continue; }
      if (!r.csm_id || !r.csm_active) { out.no_csm.push(r.order_no); continue; }
      // Taken in one write, so two clicks remind once.
      const { count } = await prisma.order.updateMany({
        where: { id: r.id, OR: [{ invoice_reminded_at: null }, { invoice_reminded_at: { lt: new Date(now.getTime() - REMIND_GAP_MS) } }] },
        data: { invoice_reminded_at: now },
      });
      if (!count) { out.skipped_recent++; continue; }
      byCsm.set(r.csm_id, [...(byCsm.get(r.csm_id) ?? []), r]);
    }
    const short = await shortNames();
    for (const [csmId, orders] of byCsm) {
      const n = orders.length;
      await notifyUser(
        csmId,
        n === 1 ? `Reminder: request the bill of ${orders[0].order_no}` : `Reminder: request ${n} bills`,
        `${req.user!.name} (Accounts) is ready to bill ${listBills(orders.map((o) => ({ order_no: o.order_no, client_name: short(o.client_name) })))}. Open ${n === 1 ? "the order" : "each order"} and press Request Bill.`,
        "warning",
        n === 1 ? orders[0].id : null,
        n === 1 ? `order/${orders[0].id}` : "bill-requests",
      );
      out.reminded += n;
      out.csms++;
    }
    return res.json(out);
  } catch (err) {
    return fail(res, err, "remindCsms");
  }
};

/** GET /api/billing/requests?view=open|done: a CSM sees those of the orders they answer for, Accounts and the Admin all. */
export const listBillRequests = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const mine: Prisma.BillRequestWhereInput = user.role === "CSM" ? { OR: [{ csm_id: csmFilter(user.id) }, { order: await csmBillScope(user.id) }] } : {};
    const by: Record<string, Prisma.BillRequestWhereInput> = {
      open: { status: { in: OPEN } },
      done: { status: { in: ["CONFIRMED", "CANCELLED"] } },
    };
    const view = req.query.view === "done" ? "done" : "open";
    const [rows, open, done] = await Promise.all([
      prisma.billRequest.findMany({ where: { AND: [mine, by[view]] }, include: requestInclude, orderBy: view === "done" ? { decided_at: "desc" } : { created_at: "desc" }, take: 300 }),
      prisma.billRequest.count({ where: { AND: [mine, by.open] } }),
      prisma.billRequest.count({ where: { AND: [mine, by.done] } }),
    ]);
    return res.json({ requests: rows.map(requestOut), counts: { open, done } });
  } catch (err) {
    return fail(res, err, "listBillRequests");
  }
};

/** The request, if this person may see it: Accounts, the Admin, the order's CSM or the client's financial backup. */
export async function requestFor(id: number, user: { id: number; role: string }) {
  const r = await prisma.billRequest.findUnique({ where: { id }, include: requestInclude });
  if (!r) throw new HttpError(404, "Bill request not found.");
  if (user.role === "CSM" && !isTheirs(r.csm_id, user.id) && !isTheirs(r.order.created_by, user.id) && !(await delegated(prisma, r.order.client_id, user.id, "backup_finance")))
    throw new HttpError(404, "Bill request not found.");
  return r;
}

/** POST /api/billing/requests/:id/file?name=: the bill itself, as the request body. */
export const uploadBillFile = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const user = req.user!;
    const r = await requestFor(idOf(req.params.id), user);
    if (!OPEN.includes(r.status as (typeof OPEN)[number])) throw new HttpError(409, "This request is already settled.");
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
        where: { id: r.id, status: { in: OPEN } },
        data: { file_name: name, file_mime: mime, file_size: data.length },
      });
      if (!count) throw new HttpError(409, "This request is already settled.");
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

/** The bytes of the bill attached to a request, or null when it has none. */
export async function billFileBytes(requestId: number): Promise<Buffer | null> {
  const file = await prisma.billRequestFile.findUnique({ where: { request_id: requestId } });
  return file?.data ? Buffer.from(file.data) : file?.storage_key ? ((await objectStore?.get(file.storage_key)) ?? null) : null;
}

/** GET /api/billing/requests/:id/file */
export const getBillFile = async (req: Request, res: Response) => {
  try {
    const r = await requestFor(idOf(req.params.id), req.user!);
    const data = await billFileBytes(r.id);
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

const billBody = z.object({
  invoice_no: z.string().trim().min(1, "Enter the bill number.").max(50),
  bill_amount: money,
  /** In rupees; the client pays the amount and the tax (owner, 2026-12-25). */
  tax_amount: z.coerce.number({ invalid_type_error: "Enter the tax, or 0." }).finite().min(0, "The tax cannot be below zero.").max(99_999_999).multipleOf(0.01, "Use at most two decimals.").default(0),
  billing_date: z.coerce.date({ invalid_type_error: "Pick the bill date." }).refine((d) => d.getTime() <= Date.now() + 86_400_000, "The bill date cannot be in the future."),
  store_ids: z.array(z.number().int().positive()).max(500).default([]),
  promo_name: z.string().trim().max(150, "The promo name can be up to 150 letters.").nullish(),
});

/** POST /api/billing/requests/:id/bill: Accounts raises the bill the CSM asked for. The file goes up first. */
export const makeRequestedBill = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await requestFor(idOf(req.params.id), user);
    const b = read(billBody, req.body);
    if (!OPEN.includes(r.status as (typeof OPEN)[number])) throw new HttpError(409, "This request is already settled.");
    if (!r.file_name) throw new HttpError(400, "Attach the bill first.");
    // The promo name is the bill's own; the request does not keep it.
    const { promo_name: _promo, ...asked } = b;
    const invoice = await raiseBill(r.order_id, b, user, async (tx, invoiceId) => {
      const { count } = await tx.billRequest.updateMany({
        where: { id: r.id, status: { in: OPEN } },
        data: { ...asked, status: "CONFIRMED", decided_by: user.id, decided_at: new Date(), invoice_id: invoiceId },
      });
      if (!count) throw new FinanceConflict("This bill was just made by someone else. Reload and check it.");
    });
    // The order's CSM hears from raiseBill; a backup who asked instead is told here.
    if (r.asked_by && r.asked_by !== r.order.created_by && r.asked_by !== user.id)
      await notifyUser(r.asked_by, `Invoice ${b.invoice_no} raised on ${r.order.order_no}`, `Billed ${inr(round2(b.bill_amount + b.tax_amount))}${b.tax_amount ? ` with ${inr(b.tax_amount)} tax` : ""}.`, "success", r.order_id).catch(() => {});
    return res.status(201).json(serializeDecimals(invoice));
  } catch (err) {
    const refused = billRefusal(err);
    if (refused) return res.status(refused.status).json({ message: refused.message });
    return fail(res, err, "makeRequestedBill");
  }
};

const reasonBody = z.object({ reason: z.string().trim().min(3, "Say why the request is sent back.").max(500) });

/** POST /api/billing/requests/:id/cancel: Accounts sends it back with a reason, or the CSM takes it back. */
export const cancelBillRequest = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await requestFor(idOf(req.params.id), user);
    const byCsm = user.role === "CSM";
    const reason = byCsm ? null : read(reasonBody, req.body).reason;
    await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.billRequest.updateMany({
        where: { id: r.id, status: { in: OPEN } },
        data: { status: "CANCELLED", return_reason: reason, returned_at: new Date(), decided_by: user.id, decided_at: new Date() },
      });
      if (!count) throw new HttpError(409, "This request is already settled.");
    });
    const no = r.order.order_no;
    if (byCsm) await notifyRole("ACCOUNTS", `Bill request withdrawn: ${no}`, `${user.name} took back the request for the bill of ${no}.`, "info", r.order_id, `bill-requests/done/${r.order_id}`).catch(() => {});
    else
      for (const id of new Set([r.csm_id, r.asked_by]))
        if (id && id !== user.id) await notifyUser(id, `Bill request sent back: ${no}`, `${user.name}: ${reason}. Request the bill again once it is sorted.`, "warning", r.order_id, `order/${r.order_id}`).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "cancelBillRequest");
  }
};

/** For the accountant's dashboard: what is held as advance, the bills asked for, and the CSMs who have not asked. */
export async function accountsExtras(now = new Date(), fy?: Fy | null) {
  const [toMake, waiting, withMoney] = await Promise.all([
    prisma.billRequest.count({ where: { status: { in: OPEN } } }),
    toBillRows(fy, now),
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
  for (const r of waiting) {
    if (r.request_id || r.cash_review || !r.csm_id || !r.csm_active) continue;
    const c = csms.get(r.csm_id) ?? { csm_id: r.csm_id, csm_name: r.csm_name, count: 0, oldest_days: 0 };
    c.count++;
    c.oldest_days = Math.max(c.oldest_days, r.days_waiting);
    csms.set(r.csm_id, c);
  }
  return {
    advances,
    not_requested: [...csms.values()].sort((a, b) => b.oldest_days - a.oldest_days || b.count - a.count),
    bills_to_make: toMake,
  };
}
