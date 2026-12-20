import { currentFyStartYear } from "./fy";
import { computeTotals } from "./order-totals";
import { withRole } from "./roles";

/**
 * Cash customers (owner, 2026-12-20). An order for a client marked cash is billed by the
 * system the moment the whole order is installed: one bill for the full value on its own
 * number series, CASH/26-27/0001, so it goes straight to payment to collect. Nobody types an
 * invoice number for it.
 */

/** "26-27" for the financial year `at` falls in (1 April, India time). */
export function cashFyCode(at: Date = new Date()): string {
  const start = currentFyStartYear(at);
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

/** The next number of the year's CASH series, taken inside the caller's transaction. */
export async function nextCashInvoiceNo(tx: any, at: Date = new Date()): Promise<string> {
  const fy = cashFyCode(at);
  const rows: { last_number: number }[] = await tx.$queryRaw`
    INSERT INTO "CashInvoiceSequence" ("fy_code", "last_number") VALUES (${fy}, 1)
    ON CONFLICT ("fy_code") DO UPDATE SET "last_number" = "CashInvoiceSequence"."last_number" + 1
    RETURNING "last_number"`;
  return `CASH/${fy}/${String(rows[0].last_number).padStart(4, "0")}`;
}

/**
 * Raise the cash bill for an installed order when its client is a cash customer and nothing
 * is billed yet. Returns the bill, or null when none was due. Call inside the transaction that
 * installed the last store; the caller recomputes the order's status afterwards.
 */
export async function issueCashBill(tx: any, orderId: number, at: Date = new Date()) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: {
      items: true,
      adjustments: { where: { status: "Approved" } },
      stores: { select: { id: true, installed_at: true, invoice_id: true } },
      invoices: { select: { id: true } },
    },
  });
  if (!order || order.invoices.length > 0) return null;
  if (order.stores.length === 0 || order.stores.some((s: { installed_at: Date | null }) => !s.installed_at)) return null;
  const client = await tx.client.findFirst({
    where: { name: { equals: order.client_name, mode: "insensitive" }, is_cash: true },
    select: { id: true },
  });
  if (!client) return null;
  const value = computeTotals(order.items, order.adjustments).total_amount;
  if (!(value > 0)) return null;

  const invoice_no = await nextCashInvoiceNo(tx, at);
  const invoice = await tx.invoice.create({
    data: { order_id: orderId, invoice_no, bill_amount: value, billing_date: at, billing_completed_at: at, is_cash: true },
  });
  await tx.orderStore.updateMany({ where: { order_id: orderId, invoice_id: null }, data: { invoice_id: invoice.id } });

  // Told in the same transaction, so no notice is left behind if the install rolls back.
  const amount = `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const accounts = await tx.user.findMany({ where: { ...withRole("ACCOUNTS"), is_active: true }, select: { id: true } });
  const told = new Set<number>(accounts.map((u: { id: number }) => u.id));
  const rows = [...told].map((user_id) => ({
    user_id,
    title: `Cash bill ${invoice_no}: collect ${amount}`,
    body: `${order.order_no} for ${order.client_name} is installed. Cash bill ${invoice_no} was raised for ${amount}; record the payment when it is collected.`,
    kind: "info",
    order_id: orderId,
  }));
  if (order.created_by && !told.has(order.created_by)) {
    rows.push({
      user_id: order.created_by,
      title: `Collect ${amount} for ${order.order_no}`,
      body: `${order.order_no} is installed. Cash bill ${invoice_no} for ${amount} is waiting for the customer's payment.`,
      kind: "info",
      order_id: orderId,
    });
  }
  if (rows.length > 0) await tx.notification.createMany({ data: rows });
  return invoice;
}
