import type { Prisma } from "@prisma/client";
import { billPayable, EPSILON } from "./order-billing";

/**
 * Payments belong to the order; bills are a separate thing (owner, 2026-12-22). A client may pay
 * before any bill is raised, in part, or in full. Every payment is a row in OrderPayment, and a
 * correction is a further signed row, so the list always adds up to what was received.
 *
 * `Invoice.amount_received` is the part of that money put against the bill. What is on the order
 * but not on a bill is the advance. It goes to the oldest bill by itself, as soon as there is one.
 */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface OrderMoney {
  /** Everything received on the order. */
  paid: number;
  /** The part put against its bills. */
  applied: number;
  /** Received, with no bill to set it against yet. */
  advance: number;
}

export function orderMoney(payments: { amount: unknown }[], invoices: { amount_received?: unknown }[]): OrderMoney {
  const ledger = round2(payments.reduce((s, p) => s + Number(p.amount ?? 0), 0));
  const applied = round2(invoices.reduce((s, i) => s + Number(i.amount_received ?? 0), 0));
  return { paid: Math.max(ledger, applied), applied, advance: round2(Math.max(0, ledger - applied)) };
}

/**
 * Put money that is on the order, but on no bill, against its bills, oldest first. Called each
 * time the order's status is worked out, so a bill raised by any path picks up the advance.
 * Returns true when a bill changed.
 */
export async function applyAdvance(tx: Prisma.TransactionClient, orderId: number): Promise<boolean> {
  const payments = await tx.orderPayment.findMany({ where: { order_id: orderId }, orderBy: [{ paid_on: "asc" }, { id: "asc" }] });
  if (payments.length === 0) return false;
  const invoices = await tx.invoice.findMany({
    where: { order_id: orderId },
    orderBy: [{ billing_date: { sort: "asc", nulls: "last" } }, { id: "asc" }],
  });
  let left = orderMoney(payments, invoices).advance;
  if (left < EPSILON) return false;
  const latest = payments.filter((p) => Number(p.amount) > 0).at(-1);
  let changed = false;
  for (const inv of invoices) {
    if (left < EPSILON) break;
    const received = Number(inv.amount_received ?? 0);
    const due = round2(billPayable(inv) - received);
    if (due < EPSILON) continue;
    const put = Math.min(due, left);
    left = round2(left - put);
    changed = true;
    await tx.invoice.update({
      where: { id: inv.id },
      data: {
        amount_received: round2(received + put),
        payment_received_at: latest?.paid_on ?? new Date(),
        payment_received_by: latest?.recorded_by ?? null,
      },
    });
  }
  return changed;
}
