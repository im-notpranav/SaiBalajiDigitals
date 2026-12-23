// The order list routes read their address through this file. A route's search parser ships in the
// app's first download, so it must not import the filter bar, which brings the date picker with it.

/** "all" is both together: what a dashboard total counts. */
export type OrdersSection = "active" | "completed" | "all";

export interface OrdersSearch {
  q?: string;
  section?: OrdersSection;
  /** Order dates, yyyy-MM-dd. */
  from?: string;
  to?: string;
  /** The exact name of the person who created the order. */
  creator?: string;
  /** Only orders allotted and not filled yet: no stores and no items. */
  waiting?: boolean;
  /** Which page of results, from 2 up; page 1 leaves it out. */
  page?: number;
}

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

export function parseOrdersSearch(search: Record<string, unknown>): OrdersSearch {
  return {
    // A search for digits arrives as a number once the router has read the URL.
    q: typeof search.q === "number" ? String(search.q) : text(search.q),
    section: search.section === "active" || search.section === "completed" || search.section === "all" ? search.section : undefined,
    from: day(search.from),
    to: day(search.to),
    creator: text(search.creator),
    // The router reads ?waiting=1 as the number 1; a link may also say true.
    waiting: search.waiting === 1 || search.waiting === "1" || search.waiting === true ? true : undefined,
    page: Number.isInteger(Number(search.page)) && Number(search.page) > 1 ? Number(search.page) : undefined,
  };
}
