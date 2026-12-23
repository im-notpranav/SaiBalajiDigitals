/**
 * Who may not see money (role review D2, 2026-12-11): the Production Manager (role key
 * OPERATION_MANAGER) oversees orders from production to installation, without rates, amounts,
 * bills or payments. The Production Executive and operators already get their own money-free
 * views. The Cost Control Manager opens an order from a payment request without its amounts, and
 * the Designer works on orders without them.
 */
export const hidesMoney = (role: string | undefined) => role === "OPERATION_MANAGER" || role === "PRODUCTION_MANAGER" || role === "COST_CONTROL_MANAGER" || role === "DESIGNER";

const ITEM_MONEY = ["rate", "amount", "adjustment_amount", "original_amount", "rate_requested"] as const;
const ORDER_MONEY = ["advance_limit","advance_approved_by","cash_review_at","cash_reviewed_by","closeRequests","remarks_other_text","closer","closed_by","closed_at","total_amount", "loss_amount", "adjustment_amount", "billing", "write_off_amount", "order_value"] as const;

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
