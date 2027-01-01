import type { OrderStatus, Prisma } from "@prisma/client";
import { CREDIT_FIELDS } from "./order-billing";
import { deriveStatus, recomputeOrderStatus } from "./order-derive";

/** Why an order cannot be reopened, or null. Free and hand-closed orders can; paid and merged ones stay closed. */
const reopenInclude = {
  items: true,
  adjustments: { where: { status: "Approved" as const } },
  stores: { select: { installed_at: true, invoice_id: true } },
  invoices: { select: { bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true } },
} satisfies Prisma.OrderInclude;
type ReopenOrder = Prisma.OrderGetPayload<{ include: typeof reopenInclude }>;

export function reopenProblem(order: ReopenOrder): string | null {
  if (order.merged_into_id) return `This order was merged into ${order.merged_into_no}. Open that order instead.`;
  if (order.status === "PaymentReceived") return "A fully paid order stays closed.";
  if (order.status !== "Completed") return "This order is not closed.";
  // Closed by hand after every rupee came in: reopening would only close it again as paid.
  // Not a cancelled one: its bill was credited in full, and it may be wanted after all.
  if (!order.cancelled_at && deriveStatus({ ...order, status: "Active" }) === "PaymentReceived") return "A fully paid order stays closed.";
  return null;
}

export const loadForReopen = (db: Prisma.TransactionClient, id: number) => db.order.findUnique({ where: { id }, include: reopenInclude });

/**
 * Reopens a closed order (owner, 2026-12-23): admin only, or an admin approving the CSM's
 * request. The closing stamp and write-off go, the status is worked out afresh, and a free order
 * stays open until something on it changes (`hold_auto_close`).
 * Runs inside the caller's transaction, which has set `app.current_user_id`.
 */
export async function reopenOrder(tx: Prisma.TransactionClient, id: number, byUserId: number, reason: string): Promise<{ problem: string } | { status: string }> {
  const order = await loadForReopen(tx, id);
  if (!order) return { problem: "Order not found" };
  const problem = reopenProblem(order);
  if (problem) return { problem };
  if (!await clearClosure(tx, order, byUserId, reason, "Active", true))
    return { problem: "This order has just changed. Refresh and try again." };
  return { status: await recomputeOrderStatus(tx, id) };
}

/** An approved price-changing reprint may also reopen a paid order. Ordinary reopen checks stay above. */
export async function clearClosure(
  tx: Prisma.TransactionClient, order: { id: number; status: OrderStatus; cancelled_at: Date | null }, byUserId: number,
  reason: string, status: OrderStatus, holdAutoClose = false,
) {
  const { count } = await tx.order.updateMany({
    where: { id: order.id, status: order.status },
    data: {
      status,
      remarks: null,
      remarks_other_text: null,
      closed_at: null,
      closed_by: null,
      write_off_amount: null,
      closed_auto: false,
      hold_auto_close: holdAutoClose,
      cancelled_at: null,
      cancelled_by: null,
      cancel_reason: null,
    },
  });
  if (!count) return false;
  await tx.orderChangeLog.create({
    data: { order_id: order.id, changed_by: byUserId, field_changed: "Reopened", old_value: order.status === "PaymentReceived" ? "Paid" : order.cancelled_at ? "Cancelled" : "Closed", new_value: reason.slice(0, 500) },
  });
  return true;
}
