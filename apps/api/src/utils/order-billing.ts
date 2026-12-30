import { isWarrantyRedo, redoUnbilled, type RedoLine } from "./redo";
import { computeTotals, ratesWaiting } from "./order-totals";

/**
 * Bills belong to the order (role review D13, 2026-12-11). Any number of bills may be raised
 * against an order, each naming the stores it covers or none at all; together they may not
 * exceed the order's billable value. The order is fully billed when they add up to it, and
 * closes by itself (PaymentReceived) once every bill is paid in full.
 */

/** Money comparisons are on 2-decimal values; tolerate float noise below half a paisa. */
export const EPSILON = 0.005;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

type Amount = any;

/** What the client pays on a bill: the amount and the tax on it (owner, 2026-12-25). */
export const billTotal = (bill: { bill_amount: Amount; tax_amount: Amount }) => round2(Number(bill.bill_amount ?? 0) + Number(bill.tax_amount ?? 0));

/** A bill's own columns for its credit notes, for a `select`. Balances need them, so their types ask for them. */
export const CREDIT_FIELDS = { credit_amount: true, credit_tax: true, rebill_amount: true } as const;

/** What the client has to pay on a bill: its total, less the credit notes issued on it (owner, 2026-12-30). */
export const billPayable = (bill: { bill_amount: Amount; tax_amount: Amount; credit_amount: Amount; credit_tax: Amount }) =>
  round2(billTotal(bill) - Number(bill.credit_amount ?? 0) - Number(bill.credit_tax ?? 0));

/** The part of a bill that counts against the order's value: work credited to be billed again is left out. */
export const billCounts = (bill: { bill_amount: Amount; rebill_amount: Amount }) => round2(Number(bill.bill_amount ?? 0) - Number(bill.rebill_amount ?? 0));

export interface BillingFigures {
  /** The billable value: lines and approved adjustments, confirmed losses left out. */
  value: number;
  /** All bills raised so far, before tax, less work credited to be billed again: this is what the value is checked against. */
  billed: number;
  /** The tax on those bills, less the tax credited, paid by the client on top. */
  tax: number;
  /** Given up by credit notes that lower the bill for good, before tax. */
  credited: number;
  /** All money received so far, the advance included. */
  received: number;
  /** Received with no bill to set it against yet (owner, 2026-12-22). */
  advance: number;
  /** Value not yet on a bill (never below 0). */
  left_to_bill: number;
  /** Billed, tax included, but not yet received. */
  outstanding: number;
  /** Value and tax not yet received: what closing the order now would write off. */
  short: number;
  /** Bills add up to the value (to the paisa). */
  fully_billed: boolean;
  /** Billed above the value, after the value was lowered: a bill needs editing down. */
  over_billed: number;
}

export function billingFigures(order: {
  items?: any[] | null;
  /** Approved whole-order adjustments only (unapproved rows are ignored anyway). */
  adjustments?: any[] | null;
  invoices?: { bill_amount: any; tax_amount: any; credit_amount: any; credit_tax: any; rebill_amount: any; amount_received?: any }[] | null;
  /** The order's payments. Left out, only what is on its bills counts as received. */
  payments?: { amount: any }[] | null;
}): BillingFigures {
  const value = computeTotals(order.items, order.adjustments).total_amount;
  const invoices = order.invoices ?? [];
  const billed = round2(invoices.reduce((s, i) => s + billCounts(i), 0));
  const tax = round2(invoices.reduce((s, i) => s + Number(i.tax_amount ?? 0) - Number(i.credit_tax ?? 0), 0));
  const credited = round2(invoices.reduce((s, i) => s + Number(i.credit_amount ?? 0) - Number(i.rebill_amount ?? 0), 0));
  const applied = round2(invoices.reduce((s, i) => s + Number(i.amount_received ?? 0), 0));
  const ledger = round2((order.payments ?? []).reduce((s, p) => s + Number(p.amount ?? 0), 0));
  const received = Math.max(applied, ledger);
  return {
    value,
    billed,
    tax,
    credited,
    received,
    advance: round2(received - applied),
    left_to_bill: round2(Math.max(0, value - billed)),
    outstanding: round2(Math.max(0, billed + tax - credited - applied)),
    short: round2(Math.max(0, value + tax - credited - received)),
    fully_billed: invoices.length > 0 && Math.abs(billed - value) < EPSILON,
    over_billed: round2(Math.max(0, billed - value)),
  };
}

/** What may still go on a bill, given the bills other than `exceptInvoiceId`. */
export function roomToBill(
  order: { items?: any[] | null; adjustments?: any[] | null; invoices?: { id?: number; bill_amount: any; tax_amount: any; credit_amount: any; credit_tax: any; rebill_amount: any }[] | null },
  exceptInvoiceId?: number,
) {
  const others = (order.invoices ?? []).filter((i) => i.id !== exceptInvoiceId);
  const f = billingFigures({ ...order, invoices: others });
  return round2(Math.max(0, f.value - f.billed));
}

/**
 * The value that may be on bills now (owner, 2026-12-20: only installed work is billed). While
 * any store is still out, that is the installed stores' own lines and adjustments, and the
 * installed lines of a store only partly in (owner, 2026-12-24: one line is enough to ask for a
 * bill); once every store is in, the whole order value, whole-order adjustments included.
 */
export function installedValue(order: {
  items?: any[] | null;
  adjustments?: any[] | null;
  stores?: { id: number; installed_at: Date | string | null }[] | null;
}): number {
  const stores = order.stores ?? [];
  const items = order.items ?? [];
  const adjustments = order.adjustments ?? [];
  if (stores.length === 0 || stores.every((s) => s.installed_at)) return computeTotals(items, adjustments).total_amount;
  let sum = 0;
  for (const s of stores) {
    const lines = items.filter((i) => i.order_store_id === s.id);
    const changes = adjustments.filter((a) => a.order_store_id === s.id);
    // An Extra Amount on a store waits until the whole store is in; a Less Amount comes off at once.
    sum += (s.installed_at
      ? computeTotals(lines, changes)
      : computeTotals(lines.filter((i) => i.installed_at), changes.filter((a) => a.type === "LessAmount"))
    ).total_amount;
  }
  return round2(sum);
}

/** Whether any work is in: a whole store, or one line of it. */
export const anyInstalled = (order: { stores?: { installed_at: Date | string | null }[] | null; items?: ({ installed_at?: Date | string | null } & RedoLine)[] | null }) =>
  (order.stores ?? []).some((s) => s.installed_at) || (order.items ?? []).some((i) => i.installed_at && !isWarrantyRedo(i) && !redoUnbilled(i));

/** A cash or No Bill order is billed by the system once everything is installed, so nobody asks for it before. */
export const systemBills = (
  order: { advance_limit?: unknown; invoices?: unknown[] | null; stores?: { installed_at: Date | string | null }[] | null },
  notBilled: boolean,
) => notBilled && !Number(order.advance_limit) && !order.invoices?.length && (order.stores ?? []).some((s) => !s.installed_at);

/** Remaining authorised billing capacity, including a separately approved advance. */
export function authorisedRoom(order: Parameters<typeof installedValue>[0] & {
  invoices?: { bill_amount: any; tax_amount: any; credit_amount: any; credit_tax: any; rebill_amount: any }[] | null;
  advance_limit?: unknown;
  cash_review_at?: Date | null;
  cash_reviewed_by?: number | null;
}) {
  if (order.cash_review_at && !order.cash_reviewed_by) return 0;
  if (ratesWaiting(order.items)) return 0;
  const f = billingFigures(order);
  return Math.min(f.left_to_bill, round2(Math.max(0, installedValue(order) + Number(order.advance_limit ?? 0) - f.billed)));
}

/** Installed value remaining, excluding advances. */
export function installedLeftToBill(order: Parameters<typeof installedValue>[0] & { invoices?: { bill_amount: any; rebill_amount: any }[] | null }): number {
  const billed = (order.invoices ?? []).reduce((s, i) => s + billCounts(i), 0);
  return round2(Math.max(0, installedValue(order) - billed));
}

/**
 * Keep each bill's billing_completed_at in step with the order: stamped on every bill once
 * the bills add up to the order value, cleared while they fall short. Call inside the
 * transaction, after the bill write.
 */
export async function stampBillingComplete(tx: any, orderId: number) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: { items: true, adjustments: { where: { status: "Approved" } }, invoices: true },
  });
  if (!order) return;
  const { fully_billed } = billingFigures(order);
  if (fully_billed) {
    await tx.invoice.updateMany({ where: { order_id: orderId, billing_completed_at: null }, data: { billing_completed_at: new Date() } });
  } else {
    await tx.invoice.updateMany({ where: { order_id: orderId, billing_completed_at: { not: null } }, data: { billing_completed_at: null } });
  }
}
