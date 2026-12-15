/** Small helpers shared by the quotation pages and the quotation form. */

export type QuoteBase = "/admin" | "/employee";

export const ddmmyyyy = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};
export const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));
export const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export const detailRoute = (base: QuoteBase) =>
  base === "/admin" ? ("/admin/quotations/$id" as const) : ("/employee/quotations/$id" as const);
export const orderRoute = (base: QuoteBase) =>
  base === "/admin" ? ("/admin/orders/$id" as const) : ("/employee/orders/$id" as const);

/** "store|area" in lower case: lines with the same key belong to one store on the form and the order. */
export const storeKey = (store: string, area: string) =>
  `${store.trim().toLowerCase()}|${area.trim().toLowerCase()}`;
