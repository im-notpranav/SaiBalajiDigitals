import { cashContactsFor, cashLabel, NOT_BILLED } from "./cash-customer";
import { uniqueClientId } from "./client-owner";
import { currentFyStartYear } from "./fy";
import { computeTotals, ratesWaiting } from "./order-totals";
import { withRole } from "./roles";

/**
 * Cash customers (owner, 2026-12-20). An order for a client marked cash is billed by the
 * system the moment the whole order is installed: one bill for the full value on its own
 * number series, CASH/26-27/0001, so it goes straight to payment to collect. Nobody types an
 * invoice number for it. A No Bill client's order works the same way on its own series,
 * NB/26-27/0001, and falls due after the client's credit days (owner, 2026-12-29).
 */
export type OwnSeries = "CASH" | "NB";
const NO_BILL_NO = /^NB\/\d{2}-\d{2}\/\d+$/;

/** Whether the system raised this bill for a No Bill client. */
export const isNoBill = (i: { is_cash: boolean; invoice_no: string }) => i.is_cash && NO_BILL_NO.test(i.invoice_no);

/** Days to pay: a cash bill is due at once, any other after the client's credit days. */
export const creditDaysOf = (i: { is_cash: boolean; invoice_no: string }, clientDays: number | undefined) =>
  i.is_cash && !isNoBill(i) ? 0 : (clientDays ?? 30);

/** "26-27" for the financial year `at` falls in (1 April, India time). */
export function cashFyCode(at: Date = new Date()): string {
  const start = currentFyStartYear(at);
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

/** The next number of the year's series, taken inside the caller's transaction. */
export async function nextCashInvoiceNo(tx: any, at: Date = new Date(), series: OwnSeries = "CASH"): Promise<string> {
  const fy = cashFyCode(at);
  // The CASH series has always counted under the bare year.
  const key = series === "CASH" ? fy : `${series}/${fy}`;
  const rows: { last_number: number }[] = await tx.$queryRaw`
    INSERT INTO "CashInvoiceSequence" ("fy_code", "last_number") VALUES (${key}, 1)
    ON CONFLICT ("fy_code") DO UPDATE SET "last_number" = "CashInvoiceSequence"."last_number" + 1
    RETURNING "last_number"`;
  return `${series}/${fy}/${String(rows[0].last_number).padStart(4, "0")}`;
}

/**
 * Raise the bill for an installed order when its client is a cash customer or No Bill, and nothing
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
      payments: { select: { amount: true } },
    },
  });
  if (!order || order.invoices.length > 0) return null;
  if (order.stores.length === 0 || order.stores.some((s: { installed_at: Date | null }) => !s.installed_at)) return null;
  const clientId = order.client_id ?? await uniqueClientId(tx, order.client_name);
  if (!clientId) return null;
  const client = await tx.client.findFirst({
    where: { id: clientId, ...NOT_BILLED },
    select: { id: true, is_cash: true },
  });
  if (!client) return null;
  // Raised when the rate is decided, which works the order's status out again.
  if (ratesWaiting(order.items)) return null;
  const value = computeTotals(order.items, order.adjustments).total_amount;
  if (!(value > 0)) return null;

  const invoice_no = await nextCashInvoiceNo(tx, at, client.is_cash ? "CASH" : "NB");
  const what = client.is_cash ? "Cash bill" : "No Bill entry";
  const forWhom = cashLabel(order.client_name, (await cashContactsFor([order], tx)).get(orderId));
  const invoice = await tx.invoice.create({
    data: { order_id: orderId, invoice_no, bill_amount: value, billing_date: at, billing_completed_at: at, is_cash: true, made_by_name: "System" },
  });
  await tx.orderStore.updateMany({ where: { order_id: orderId, invoice_id: null }, data: { invoice_id: invoice.id } });

  // Told in the same transaction, so no notice is left behind if the install rolls back.
  const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const amount = inr(value);
  // Money taken before the installation (2026-12-28) goes on this bill, so only the rest is asked for.
  const paid = order.payments.reduce((s: number, p: { amount: unknown }) => s + Number(p.amount), 0);
  const left = Math.max(0, Math.round((value - paid) * 100) / 100);
  const taken = paid > 0 ? ` ${inr(Math.min(paid, value))} is already received.` : "";
  const accounts = await tx.user.findMany({ where: { ...withRole("ACCOUNTS"), is_active: true }, select: { id: true } });
  const told = new Set<number>(accounts.map((u: { id: number }) => u.id));
  const rows = [...told].map((user_id) => ({
    user_id,
    title: left > 0 ? `${what} ${invoice_no}: collect ${inr(left)}` : `${what} ${invoice_no}: paid in full`,
    body: `${order.order_no} for ${forWhom} is installed. ${what} ${invoice_no} was raised for ${amount}${left > 0 ? "; record the payment when it is collected" : ""}.${taken}`,
    kind: "info",
    order_id: orderId,
  }));
  if (left > 0 && order.created_by && !told.has(order.created_by)) {
    rows.push({
      user_id: order.created_by,
      title: `Collect ${inr(left)} for ${order.order_no}`,
      body: `${order.order_no} is installed. ${what} ${invoice_no} for ${amount} is waiting for the customer's payment.${taken}`,
      kind: "info",
      order_id: orderId,
    });
  }
  if (rows.length > 0) await tx.notification.createMany({ data: rows });
  return invoice;
}

/** At installation, never overwrite an existing cash customer's advance or create a second bill. */
export async function reviewPriorCashBills(tx: import("@prisma/client").Prisma.TransactionClient,
  order: { id: number; client_id: number | null; client_name: string; order_no: string }) {
  const clientId = order.client_id ?? await uniqueClientId(tx, order.client_name);
  if (!clientId) return;
  const cash = await tx.client.findFirst({
    where: { id: clientId, ...NOT_BILLED },
  });
  if (!cash) return;
  const changed = await tx.order.updateMany({
    where: { id: order.id, OR: [{ cash_review_at: null }, { cash_reviewed_by: { not: null } }] },
    data: { cash_review_at: new Date(), cash_reviewed_by: null },
  });
  if (!changed.count) return;
  const users = await tx.user.findMany({ where: { ...withRole("ACCOUNTS"), is_active: true }, select: { id: true } });
  await tx.notification.createMany({ data: users.map(u => ({
    user_id: u.id, order_id: order.id, kind: "warning",
    title: "Cash reconciliation required",
    body: order.order_no + " already has a bill. Reconcile existing amounts before further billing.",
  })) });
}
