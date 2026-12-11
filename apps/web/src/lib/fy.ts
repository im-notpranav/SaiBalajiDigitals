import { useSyncExternalStore } from "react";
import { queryClient } from "./query-client";

/**
 * The financial year picked in the top bar (change list 2026-12-12, part B). The API gets it as
 * `X-FY: 2025` (the year the FY starts in) on every request from an office role, and narrows
 * orders, dashboards, reports, bills and payment requests to it. See apps/api/src/utils/fy.ts.
 *
 * The pick lives in this tab only (sessionStorage) and goes back to the current FY at sign-in
 * and sign-out. Field staff never send it: their pages stay as they were.
 */

const KEY = "sbd-fy";
const IST_MS = 330 * 60_000;
const FIELD_ROLES = ["PASTER", "HELPER", "DRIVER"];

/** The calendar year today's FY started in, India time. */
export function currentFyStartYear(now: Date = new Date()): number {
  const ist = new Date(now.getTime() + IST_MS);
  return ist.getUTCMonth() < 3 ? ist.getUTCFullYear() - 1 : ist.getUTCFullYear();
}

/** 2025 reads "FY 2025-26". */
export const fyLabel = (startYear: number) => `FY ${startYear}-${String(startYear + 1).slice(-2)}`;

function readPick(): number | null {
  try {
    const n = Number(sessionStorage.getItem(KEY));
    return Number.isInteger(n) && n > 2000 && n < currentFyStartYear() ? n : null;
  } catch {
    return null;
  }
}

let picked: number | null = typeof window === "undefined" ? null : readPick();
const listeners = new Set<() => void>();

/** The FY being looked at: the one picked, else the current one. */
export const pickedFy = (): number => picked ?? currentFyStartYear();

/**
 * Looks at another FY. Everything cached was fetched for the old one, so it is thrown away
 * (the signed-in user aside) and the pages on screen load again.
 */
export function setPickedFy(startYear: number) {
  const next = startYear >= currentFyStartYear() ? null : startYear;
  if (next === picked) return;
  picked = next;
  try {
    if (next == null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, String(next));
  } catch {
    // Private mode: the pick lasts until the page reloads.
  }
  listeners.forEach((l) => l());
  void queryClient.resetQueries({ predicate: (q) => q.queryKey[0] !== "auth" });
}

/** Back to the current FY without touching the cache: for sign-in and sign-out, which clear it anyway. */
export function forgetPickedFy() {
  picked = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing stored.
  }
  listeners.forEach((l) => l());
}

/** The X-FY header value, or null for field staff and before anyone is signed in. */
export function fyHeader(): string | null {
  const me = queryClient.getQueryData<{ role?: string } | null>(["auth", "me"]);
  if (!me?.role || FIELD_ROLES.includes(me.role)) return null;
  return String(pickedFy());
}

export interface FyView {
  startYear: number;
  label: string;
  isCurrent: boolean;
  /** 1 April and 31 March, YYYY-MM-DD. */
  from: string;
  to: string;
  /** The last day worth showing: today in the current FY, else 31 March. */
  lastDay: string;
}

export function fyView(startYear: number = pickedFy()): FyView {
  const today = new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
  const to = `${startYear + 1}-03-31`;
  return {
    startYear,
    label: fyLabel(startYear),
    isCurrent: startYear === currentFyStartYear(),
    from: `${startYear}-04-01`,
    to,
    lastDay: today < to ? today : to,
  };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The FY being looked at; re-renders when it changes. */
export function useFy(): FyView {
  const year = useSyncExternalStore(subscribe, pickedFy, pickedFy);
  return fyView(year);
}

/**
 * "FY 25-26" for an order from an earlier FY than the one being looked at: the tag on an open
 * order carried into the current year (B4). Null for this FY's orders and for numbers that do
 * not follow ORD{YY}{NNNN}.
 */
export function carriedFyTag(
  orderNo: string | null | undefined,
  viewing: number = pickedFy(),
): string | null {
  const m = /^ORD(\d{2})\d{4}$/.exec(orderNo ?? "");
  if (!m) return null;
  const year = 2000 + Number(m[1]);
  return year < viewing ? `FY ${String(year).slice(-2)}-${String(year + 1).slice(-2)}` : null;
}
