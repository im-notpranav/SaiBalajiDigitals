import { billingFigures, billPayable, EPSILON } from "./order-billing";
import { isClosed } from "./order-status";

/**
 * The two tags on an order's bills (owner, 2027-01-02), worked out from rows the caller has read
 * already, so a list costs no extra query:
 *  - Balance Bill Pending: it is billed in part, and this much is still to bill. An order closed or
 *    cancelled is billed no further.
 *  - 2nd Copy Pending: tax bills whose signed copy has not come back. Cash and No Bill entries have none,
 *    and a bill credited in full is waited for no more.
 */
export interface BillTags {
  /** Still to bill, before tax; 0 for none. */
  balance: number;
  /** The numbers of the bills whose second copy is not back. */
  copies: string[];
}

/** The columns of a bill the tags read, for a `select`. */
export const TAG_FIELDS = { invoice_no: true, is_cash: true, second_copy_on: true, bill_amount: true, tax_amount: true, credit_amount: true, credit_tax: true, rebill_amount: true } as const;

type Bill = NonNullable<Parameters<typeof billingFigures>[0]["invoices"]>[number] & { invoice_no: string; is_cash: boolean; second_copy_on: Date | null };

export const copyPending = (b: Pick<Bill, "is_cash" | "second_copy_on">) => !b.is_cash && !b.second_copy_on;

/** Null when the order has neither. */
export function billTags(order: { status: string; cancelled_at: Date | null; items?: any[] | null; adjustments?: any[] | null; invoices: Bill[] }): BillTags | null {
  const left = order.invoices.length && !order.cancelled_at && !isClosed(order.status) ? billingFigures(order).left_to_bill : 0;
  const balance = left >= EPSILON ? left : 0;
  const copies = order.invoices.filter((i) => copyPending(i) && billPayable(i) >= EPSILON).map((i) => i.invoice_no);
  return balance || copies.length ? { balance, copies } : null;
}
