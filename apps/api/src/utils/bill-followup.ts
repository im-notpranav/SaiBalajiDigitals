import { anyInstalled, authorisedRoom, EPSILON, systemBills } from "./order-billing";
import { RATE_HOLD_MESSAGE, ratesWaiting } from "./order-totals";
import { NOT_BILLED } from "./cash-customer";
import { prisma } from "./prisma";

/** "T1 (Client A); T2 (Client B); and 3 more" */
export function listBills(bills: { order_no: string; client_name: string }[], shown = 5): string {
  const more = bills.length > shown ? `; and ${bills.length - shown} more` : "";
  return bills.slice(0, shown).map((b) => `${b.order_no} (${b.client_name})`).join("; ") + more;
}

/** Why the order's bill cannot be asked for now, or null. */
export function billAskBlocker(
  o: Parameters<typeof authorisedRoom>[0] & { status: string; invoices: { bill_amount: unknown; tax_amount: unknown; credit_amount: unknown; credit_tax: unknown; rebill_amount: unknown }[]; stores: { id: number; installed_at: Date | null }[]; items: { installed_at: Date | null }[] },
  notBilled: boolean,
): string | null {
  if (o.status === "Completed" || o.status === "PaymentReceived") return "This order is closed.";
  if (systemBills(o, notBilled)) return "This order is not billed. Its payment entry is made by itself once everything is installed.";
  if (o.cash_review_at && !o.cash_reviewed_by) return "Accounts is checking the cash on this order first.";
  if (ratesWaiting(o.items)) return RATE_HOLD_MESSAGE;
  if (authorisedRoom(o) >= EPSILON) return null;
  return anyInstalled(o) ? "Everything installed so far is billed already." : "Mark at least one line installed first.";
}

/** A cash customer or a No Bill client. */
export const isNotBilled = async (name: string) =>
  (await prisma.client.count({ where: { ...NOT_BILLED, name: { equals: name, mode: "insensitive" } } })) > 0;
