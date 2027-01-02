/** What the address of the stock and purchase pages can hold, so a refresh and a shared link land on the same rows. */
export const STOCK_TABS = ["stock", "moves", "purchases", "give"] as const;
export type StockTab = (typeof STOCK_TABS)[number];
export interface StockSearch {
  tab?: StockTab;
  show?: "low" | "uncosted" | "unused";
  /** In and out of this item only. */
  item?: number;
  from?: string;
  to?: string;
  supplier?: number;
  paid?: "paid" | "unpaid";
  /** The purchase bill that is open. */
  bill?: number;
  /** The order material is given to or brought back from. */
  order?: number;
  add?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const oneOf = <T extends string>(list: readonly T[], v: unknown) => list.find((x) => x === v);

/** Reads the address; what does not make sense is left out. */
export function stockSearch(s: Record<string, unknown>): StockSearch {
  const id = (k: "item" | "supplier" | "bill" | "order") => (Number(s[k]) > 0 ? { [k]: Number(s[k]) } : {});
  const day = (k: "from" | "to") => (DAY.test(String(s[k])) ? { [k]: String(s[k]) } : {});
  const tab = oneOf(STOCK_TABS, s.tab);
  const show = oneOf(["low", "uncosted", "unused"] as const, s.show);
  const paid = oneOf(["paid", "unpaid"] as const, s.paid);
  return {
    ...(tab && tab !== "stock" ? { tab } : {}), ...(show ? { show } : {}), ...(paid ? { paid } : {}),
    ...id("item"), ...id("supplier"), ...id("bill"), ...id("order"), ...day("from"), ...day("to"),
    ...(s.add ? { add: String(s.add) } : {}),
  };
}
