/**
 * Who may not see money (role review D2, 2026-12-11): the Production Manager (role key
 * OPERATION_MANAGER) oversees orders from production to installation, without rates, amounts,
 * bills or payments. The Production Executive and operators already get their own money-free
 * views. The Designer works on orders without them. The Cost Control Manager sees what the work is
 * worth (`withoutBills`), but no client bill or payment.
 */
export const hidesMoney = (role: string | undefined) => role === "OPERATION_MANAGER" || role === "PRODUCTION_MANAGER" || role === "COST_CONTROL_MANAGER" || role === "DESIGNER" || role === "TELECALLER";

const ITEM_MONEY = ["rate", "amount", "adjustment_amount", "original_amount", "rate_requested", "low_rate_asked", "low_rate_standard", "low_rate_decider"] as const;
const ORDER_MONEY = ["advance_limit","advance_approved_by","cash_review_at","cash_reviewed_by","closeRequests","remarks_other_text","closer","closed_by","closed_at","total_amount", "loss_amount", "adjustment_amount", "billing", "write_off_amount", "order_value", "bill_tags"] as const;

/** What the Cost Control Manager still sees of an order's money (owner, 2026-12-24). */
const WORTH = new Set<string>(["total_amount", "loss_amount", "adjustment_amount"]);

const stripItem = (i: any) => {
  if (!i || typeof i !== "object") return i;
  const out = { ...i };
  for (const k of ITEM_MONEY) delete out[k];
  return out;
};

/** An order (detail or list row) with every money figure taken out. */
export function withoutMoney<T extends Record<string, any>>(order: T): T {
  const out: any = { ...order };
  for (const k of ORDER_MONEY) delete out[k];
  if (Array.isArray(out.items)) out.items = out.items.map(stripItem);
  if (Array.isArray(out.stores))
    out.stores = out.stores.map((s: any) => {
      const st: any = { ...s };
      for (const k of ORDER_MONEY) delete st[k];
      if (Array.isArray(st.items)) st.items = st.items.map(stripItem);
      return st;
    });
  if ("invoices" in out) out.invoices = [];
  if ("payments" in out) out.payments = [];
  if ("adjustments" in out) out.adjustments = [];
  return out;
}

/**
 * An order for the Cost Control Manager, who checks a payment against the work: every line's rate
 * and amount, the approved changes and the total, without the client's bills and payments.
 */
export function withoutBills<T extends Record<string, any>>(order: T): T {
  const out: any = { ...order };
  for (const k of ORDER_MONEY) if (!WORTH.has(k)) delete out[k];
  for (const k of ["bill_request", "bill_ask"]) delete out[k];
  if (Array.isArray(out.adjustments)) out.adjustments = out.adjustments.filter((a: any) => a.status === "Approved");
  if ("invoices" in out) out.invoices = [];
  if ("payments" in out) out.payments = [];
  return out;
}
