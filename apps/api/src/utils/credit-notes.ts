import type { Prisma } from "@prisma/client";
import { FinanceConflict } from "./finance-guard";
import { itemBillable } from "./order-totals";
import { billingFigures, billPayable, billTotal, EPSILON, stampBillingComplete } from "./order-billing";
import { recomputeOrderStatus } from "./order-derive";

/**
 * Credit notes (owner, 2026-12-30): the CSM asks, the Admin approves, the Accountant issues. Only an
 * issued one changes a figure. The bill keeps the sum of its issued notes in its own columns, so
 * every balance is read from the bill alone; this file is the only writer of those columns.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Those that may still take money off the bill, and so use up its room. */
export const LIVE_CREDIT = ["REQUESTED", "APPROVED", "ISSUED"] as const;

type Bill = { bill_amount: unknown; tax_amount: unknown };
type Note = { amount: unknown; tax_amount: unknown };

/** What is left to credit on a bill, before tax and in tax. */
export function creditRoom(bill: Bill, live: Note[]) {
  return {
    amount: round2(Number(bill.bill_amount) - live.reduce((s, n) => s + Number(n.amount), 0)),
    tax: round2(Number(bill.tax_amount) - live.reduce((s, n) => s + Number(n.tax_amount), 0)),
  };
}

/** The tax that goes with an amount, in the bill's own proportion. The last of the amount takes the last of the tax. */
export function creditTax(bill: Bill, room: { amount: number; tax: number }, amount: number): number {
  if (Math.abs(room.amount - amount) < EPSILON) return room.tax;
  return Math.min(room.tax, round2((Number(bill.tax_amount) * amount) / Number(bill.bill_amount)));
}

type NoteLines = { kind: string; status: string; invoice_id: number; lines: { order_item_id: number | null; amount: unknown }[] };

/**
 * The line items a bill covers, and what is left to credit of each, before tax (owner, 2027-01-02).
 * A bill names the stores it is for. One that names none, as a bill in part may, can be for any line
 * that is not in a store on another bill.
 * A line lowered for good is lowered on every bill; one credited to be billed again is used up on
 * this bill only, as the next bill charges for it afresh. That next bill cannot name the store while the
 * first still covers part of it, so a bill without stores also offers what was credited to be billed again.
 */
export function creditLines<T extends { id: number; order_store_id: number | null }>(
  order: { items: T[]; stores: { id: number; invoice_id: number | null }[]; invoices: { creditNotes: NoteLines[] }[] },
  invoiceId: number,
): (T & { billable: number; left: number })[] {
  const own = new Set(order.stores.filter((s) => s.invoice_id === invoiceId).map((s) => s.id));
  const elsewhere = new Set(order.stores.filter((s) => s.invoice_id != null && s.invoice_id !== invoiceId).map((s) => s.id));
  const used = new Map<number, number>();
  const again = new Map<number, number>();
  const add = (to: Map<number, number>, lines: NoteLines["lines"]) => {
    for (const l of lines) if (l.order_item_id) to.set(l.order_item_id, round2((to.get(l.order_item_id) ?? 0) + Number(l.amount)));
  };
  for (const n of order.invoices.flatMap((i) => i.creditNotes)) {
    if (!(LIVE_CREDIT as readonly string[]).includes(n.status)) continue;
    if (n.kind !== "REBILL" || n.invoice_id === invoiceId) add(used, n.lines);
    else if (n.status === "ISSUED") add(again, n.lines);
  }
  const onAnother = (i: T) => i.order_store_id != null && elsewhere.has(i.order_store_id);
  return order.items
    .filter((i) => (own.size ? i.order_store_id != null && own.has(i.order_store_id) : !onAnother(i) || again.has(i.id)))
    .map((i) => {
      const billable = itemBillable(i);
      const most = onAnother(i) ? Math.min(billable, again.get(i.id) ?? 0) : billable;
      return { ...i, billable, left: round2(Math.max(0, most - (used.get(i.id) ?? 0))) };
    })
    .filter((i) => i.billable >= EPSILON);
}

/**
 * Brings a bill, its order's money and status in step with its issued notes. The caller holds the
 * order's finance lock and has set the acting user.
 */
export async function applyCredits(tx: Prisma.TransactionClient, invoiceId: number) {
  const bill = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { creditNotes: { where: { status: "ISSUED" }, select: { kind: true, amount: true, tax_amount: true } } },
  });
  const sum = (notes: typeof bill.creditNotes, key: "amount" | "tax_amount") => round2(notes.reduce((s, n) => s + Number(n[key]), 0));
  const credit_amount = sum(bill.creditNotes, "amount");
  const credit_tax = sum(bill.creditNotes, "tax_amount");
  const rebill_amount = sum(bill.creditNotes.filter((n) => n.kind === "REBILL"), "amount");
  const payable = billPayable({ ...bill, credit_amount, credit_tax });
  if (payable < 0) throw new FinanceConflict(`The credit notes of bill ${bill.invoice_no} would pass its ${billTotal(bill)}.`);
  // Money received above what is now owed goes back to the order, as an advance for its other bills.
  const over = Number(bill.amount_received ?? 0) > payable + EPSILON;
  await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      credit_amount, credit_tax, rebill_amount,
      ...(over ? (payable < EPSILON ? { amount_received: null, payment_received_at: null, payment_received_by: null } : { amount_received: payable }) : {}),
    },
  });
  // A bill credited in full to be billed again no longer covers its stores.
  if (Math.abs(rebill_amount - Number(bill.bill_amount)) < EPSILON) await tx.orderStore.updateMany({ where: { invoice_id: invoiceId }, data: { invoice_id: null } });
  await stampBillingComplete(tx, bill.order_id);
  const status = await recomputeOrderStatus(tx, bill.order_id);
  // An order closed by hand wrote off what was still due; a credit note takes its part out of that.
  if (status === "Completed") {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: bill.order_id },
      include: { items: true, adjustments: { where: { status: "Approved" } }, invoices: true, payments: true },
    });
    if (Number(order.write_off_amount ?? 0) > 0) await tx.order.update({ where: { id: order.id }, data: { write_off_amount: billingFigures(order).short } });
  }
  return status;
}
