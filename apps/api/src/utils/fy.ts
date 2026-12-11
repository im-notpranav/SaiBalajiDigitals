import type { NextFunction, Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { OPEN_STATUSES } from "./order-status";

/**
 * The financial year someone is looking at (change list 2026-12-12, part B).
 *
 * The web sends the year picked in the top bar as `X-FY: 2025` (the calendar year the FY starts
 * in, so 2025 is FY 2025-26). A request without it, or with a bad one, is not narrowed at all:
 * that keeps field staff, scripts and older app builds working as before.
 *
 * The rules (owner, 2026-12-12):
 *  - B3 An order belongs to the FY of its number: ORD25xxxx is FY 2025-26. An order whose number
 *    does not follow the ORD{YY}{NNNN} pattern goes by its order date.
 *  - B4 In the current FY, orders still open from earlier years show as well, until closed.
 *  - Bills, payments and field jobs go by their own date; open ones carry into the current FY too.
 */

const IST_MS = 330 * 60_000;
/** The first FY the picker offers. The business moved onto this system in FY 2024-25. */
export const FIRST_FY = 2024;

export interface Fy {
  /** The calendar year the FY starts in: 2025 for FY 2025-26. */
  start_year: number;
  /** The two-digit code in order numbers: "25". */
  yy: string;
  /** "FY 2025-26". */
  label: string;
  /** Whether this is the FY today falls in. Only the current FY carries open items forward. */
  current: boolean;
  /** 1 April 00:00 India time, as an instant. */
  start: Date;
  /** The next 1 April 00:00 India time: compare with `lt`. */
  end: Date;
  /** 1 April and 31 March as YYYY-MM-DD, India time. */
  from: string;
  to: string;
}

/** The calendar year the FY of `now` started in, India time. */
export function currentFyStartYear(now: Date = new Date()): number {
  const ist = new Date(now.getTime() + IST_MS);
  return ist.getUTCMonth() < 3 ? ist.getUTCFullYear() - 1 : ist.getUTCFullYear();
}

export function fyOf(startYear: number, now: Date = new Date()): Fy {
  return {
    start_year: startYear,
    yy: String(startYear).slice(-2),
    label: `FY ${startYear}-${String(startYear + 1).slice(-2)}`,
    current: startYear === currentFyStartYear(now),
    start: new Date(new Date(`${startYear}-04-01T00:00:00Z`).getTime() - IST_MS),
    end: new Date(new Date(`${startYear + 1}-04-01T00:00:00Z`).getTime() - IST_MS),
    from: `${startYear}-04-01`,
    to: `${startYear + 1}-03-31`,
  };
}

/** Every FY the picker offers, newest first: from FIRST_FY to the current one. */
export function fyChoices(now: Date = new Date()): Fy[] {
  const out: Fy[] = [];
  for (let y = currentFyStartYear(now); y >= FIRST_FY; y--) out.push(fyOf(y, now));
  return out;
}

/** "2025" → FY 2025-26. Anything else, or a year outside the picker's list, is null. */
export function parseFy(raw: unknown, now: Date = new Date()): Fy | null {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (typeof s !== "string" || !/^\d{4}$/.test(s.trim())) return null;
  const y = Number(s.trim());
  if (y < FIRST_FY || y > currentFyStartYear(now)) return null;
  return fyOf(y, now);
}

/** Reads `X-FY` (or `?fy=`, for links that download a file) into `req.fy`. */
export function fyContext(req: Request, _res: Response, next: NextFunction) {
  req.fy = parseFy(req.headers["x-fy"] ?? req.query.fy);
  next();
}

/** The orders of one FY by the B3 rule, without the B4 carry-forward. */
const ordersOfFy = (fy: Fy): Prisma.OrderWhereInput => ({
  OR: [
    { order_no: { startsWith: `ORD${fy.yy}` } },
    {
      AND: [{ NOT: { order_no: { startsWith: "ORD" } } }, { date: { gte: fy.start, lt: fy.end } }],
    },
  ],
});

/**
 * The orders to show for `fy`: its own orders and, in the current FY, every order still open.
 * `{}` when no FY was picked. Combine it with other filters under AND (see withFy), never by
 * spreading, so its OR does not overwrite theirs.
 */
export function fyOrderWhere(fy: Fy | null | undefined): Prisma.OrderWhereInput {
  if (!fy) return {};
  if (!fy.current) return ordersOfFy(fy);
  return { OR: [ordersOfFy(fy), { status: { in: OPEN_STATUSES } }] };
}

/** `where` narrowed to the FY's orders; `where` itself when no FY was picked. */
export function withFy(
  where: Prisma.OrderWhereInput,
  fy: Fy | null | undefined,
): Prisma.OrderWhereInput {
  return fy ? { AND: [where, fyOrderWhere(fy)] } : where;
}

/**
 * A report's ?from / ?to: the FY's own span when the request names no dates, ending today in
 * the current FY. Explicit dates always win.
 */
export function fyRangeQuery<Q extends { from?: unknown; to?: unknown }>(
  query: Q,
  fy: Fy | null | undefined,
  now: Date = new Date(),
): Q {
  if (!fy || query.from || query.to) return query;
  const today = new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);
  return { ...query, from: fy.from, to: today < fy.to ? today : fy.to };
}

/** Whether an instant falls in the FY. */
export const inFy = (d: Date | string | null | undefined, fy: Fy): boolean => {
  if (d == null) return false;
  const t = new Date(d).getTime();
  return t >= fy.start.getTime() && t < fy.end.getTime();
};

/** Whether a @db.Date (UTC midnight) or a YYYY-MM-DD day falls in the FY. */
export const dayInFy = (d: Date | string, fy: Fy): boolean => {
  const day = typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10);
  return day >= fy.from && day <= fy.to;
};
