import type { PaymentRequest } from "@/api/payments";

/**
 * What is still to be paid on a request, or null when no payment is due. Cost Control may settle one
 * for less than asked, and money can come back, so once it is paid nothing more is owed.
 */
export const leftToPay = (r: Pick<PaymentRequest, "amount" | "status" | "paid_at">): number | null =>
  r.paid_at || r.status === "REJECTED" || r.status === "CANCELLED" ? null : r.amount;
