import { businessDaysBetween } from "./order-stage";

/** The rules for chasing a bill asked of a CSM (owner, 2026-12-23). */

/** Working days a bill may wait before the CSM is reminded every day. */
export const NUDGE_CSM_DAYS = 2;
/** Working days before the Admin is told every day too. */
export const TELL_ADMIN_DAYS = 5;
/** How far ahead a CSM may promise a bill. */
export const PROMISE_MAX_DAYS = 30;

const IST_MS = 330 * 60_000;

/** Today's date in India, as yyyy-mm-dd. */
export const istDate = (now: Date) => new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);

/** A stored date (midnight UTC) as yyyy-mm-dd. */
export const dateOnly = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** What the CSM's promised date means today. The promised day itself still counts as kept. */
export function promiseState(expectedOn: Date | null, now: Date): "none" | "waiting" | "missed" {
  const on = dateOnly(expectedOn);
  if (!on) return "none";
  return on >= istDate(now) ? "waiting" : "missed";
}

/** Working days the bill has been with the CSM: since it was asked, or last sent back. */
export const daysWithCsm = (r: { created_at: Date; returned_at: Date | null }, now: Date) => businessDaysBetween(r.returned_at ?? r.created_at, now);

/** "T1 (Client A); T2 (Client B); and 3 more" */
export function listBills(bills: { order_no: string; client_name: string }[], shown = 5): string {
  const more = bills.length > shown ? `; and ${bills.length - shown} more` : "";
  return bills.slice(0, shown).map((b) => `${b.order_no} (${b.client_name})`).join("; ") + more;
}
