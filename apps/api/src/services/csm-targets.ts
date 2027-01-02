import type { Prisma, TargetBasis } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { nameCashCustomers } from "../utils/cash-customer";
import { getSetting } from "../utils/app-settings";
import { computeTotals } from "../utils/order-totals";
import { todayIst } from "../utils/report-range";
import { purgedYearList } from "./fy-archive";

/**
 * A CSM's monthly target, what they billed against it, and the incentive on the excess (owner,
 * 2026-12-30). Every page and report reads its figures from here, so they always agree.
 *
 * Achieved is the bills of the month before tax, less the credit notes on those bills, whenever they
 * were issued. The orders of people with no target are one last row, so the rows add up to the company.
 *
 * A target may also be a number of orders (owner, 2027-01-02). Reached is then the orders made out of
 * it; the incentive still comes from the billing above the rupee target kept beside it.
 */

export const HOUSE_NAME = "Sai Balaji Digitals";
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Up to this much above the target earns this percent; the last slab has no end. */
export interface Slab { upto: number | null; percent: number }

/** Each part of the excess earns its own slab's percent. */
export function incentiveOn(excess: number, slabs: Slab[]): number {
  let from = 0, sum = 0;
  for (const s of slabs) {
    const to = s.upto === null ? excess : Math.min(excess, s.upto);
    if (to > from) sum += ((to - from) * s.percent) / 100;
    from = Math.max(from, s.upto ?? excess);
  }
  return round2(sum);
}

export const isMonth = (m: unknown): m is string => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const thisMonth = () => todayIst().slice(0, 7);
export const monthDate = (m: string) => new Date(`${m}-01T00:00:00Z`);
export const monthKey = (d: Date) => d.toISOString().slice(0, 7);
export const addMonths = (m: string, n: number) => {
  const d = monthDate(m);
  return monthKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)));
};
/** The instants a month begins and ends in India. */
export const monthSpan = (m: string, to = m) => ({ start: new Date(`${m}-01T00:00:00+05:30`), end: new Date(`${addMonths(to, 1)}-01T00:00:00+05:30`) });
/** The months of the financial year this month is in, April to March. */
export const fyMonths = (m: string) => {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, i) => addMonths(`${mo >= 4 ? y : y - 1}-04`, i));
};
const istMonthOf = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 7);

export interface BillRow {
  id: number; month: string; csm: number | null; csm_name: string; client: string;
  /** Before tax. `net` is after its credit notes. */
  billed: number; credit: number; net: number;
}

/** The bills dated in a time, whoever made them. A merged order's are on the order it went into. */
export async function billsIn(span: { start: Date; end: Date }, order: Prisma.OrderWhereInput = {}): Promise<BillRow[]> {
  const inside = { gte: span.start, lt: span.end };
  const bills = await prisma.invoice.findMany({
    where: { order: { merged_into_id: null, ...order }, OR: [{ billing_date: inside }, { billing_date: null, created_at: inside }] },
    select: { id: true, bill_amount: true, credit_amount: true, billing_date: true, created_at: true, order: { select: { id: true, created_by: true, creator_name: true, client_name: true } } },
  });
  await nameCashCustomers(bills, (b) => b.order);
  return bills.map((b) => ({
    id: b.id, month: istMonthOf(b.billing_date ?? b.created_at), csm: b.order.created_by, csm_name: b.order.creator_name, client: b.order.client_name,
    billed: Number(b.bill_amount), credit: Number(b.credit_amount), net: round2(Number(b.bill_amount) - Number(b.credit_amount)),
  }));
}

/** One order as a CSM's own make of a month. */
export interface MadeRow { csm: number; month: string }

/**
 * The orders CSMs made in a time, by the order's date. Cancelled, general and lump-sum ones are not
 * counted, nor one with nothing to bill, nor one combined into another (owner, 2027-01-02).
 */
export async function ordersMade(span: { start: Date; end: Date }, csms: number[]): Promise<MadeRow[]> {
  if (!csms.length) return [];
  const orders = await prisma.order.findMany({
    where: { created_by: { in: csms }, date: { gte: span.start, lt: span.end }, cancelled_at: null, merged_into_id: null, is_general: false, is_lump_sum: false },
    select: {
      created_by: true, date: true,
      items: { select: { amount: true, remarks: true, remarks_confirmed: true, adjustment_amount: true, original_amount: true, redo_state: true } },
      adjustments: { where: { status: "Approved" }, select: { type: true, status: true, amount: true } },
    },
  });
  return orders.filter((o) => computeTotals(o.items, o.adjustments).total_amount > 0).map((o) => ({ csm: o.created_by!, month: istMonthOf(o.date) }));
}

export interface MonthRow {
  key: string;
  user_id: number | null;
  name: string;
  branch: { id: number; name: string } | null;
  month: string;
  /** What the target is counted in; null without one, and for the months of the owner's file. */
  basis: TargetBasis | null;
  /** A target in orders, and the orders made towards it. Null on the other two. */
  order_target: number | null;
  orders_done: number | null;
  /** The rupees the slabs work from, on every basis. */
  target: number | null;
  billed: number;
  credit: number;
  achieved: number;
  /** Of the target: billing, or orders when the target is in orders. */
  percent: number | null;
  reached: boolean;
  excess: number;
  /** By the slabs: this month's own once decided, today's until then. */
  calculated: number;
  incentive: {
    id: number | null;
    state: "NONE" | "OPEN" | "ELIGIBLE" | "NOT_ELIGIBLE" | "PAID";
    amount: number;
    reason: string | null;
    paid_on: string | null;
    decided_by: string | null;
    /** The figures moved after the decision, so it must be looked at again before it is paid. */
    changed: boolean;
    /** Taken from this month for an earlier one that was paid too much. */
    recovered: number;
    /** Paid too much after credit notes, not yet taken back or let go. */
    to_recover: number;
    waived: number;
  };
  /** From the owner's Excel file: no bills behind it here. */
  past: boolean;
}

/** The month's year was removed after its backup: its closed orders are gone, so its bills no longer tell. */
const isRemoved = (m: string) => purgedYearList().includes(Number(m.slice(0, 4)) - (Number(m.slice(5)) < 4 ? 1 : 0));

const sum = <T>(xs: T[], of: (x: T) => number) => round2(xs.reduce((s, x) => s + of(x), 0));
const percentOf = (a: number, target: number | null) => (target ? Math.round((a / target) * 1000) / 10 : null);

/** How far a month got: in orders when the target is in orders, in billing otherwise. */
function progress(achieved: number, target: number | null, orders: { target: number; done: number } | null) {
  const [have, want] = orders ? [orders.done, orders.target] : [achieved, target];
  return { order_target: orders?.target ?? null, orders_done: orders?.done ?? null, percent: percentOf(have, want), reached: !!want && have >= want };
}

const incentiveInclude = { decider: { select: { name: true } }, recoveredIn: { select: { amount: true } }, recovers: { select: { amount: true } } } satisfies Prisma.CsmIncentiveInclude;
type Decision = Prisma.CsmIncentiveGetPayload<{ include: typeof incentiveInclude }>;

/** Paid for a month whose bills were credited since: how much of it is still to come back. */
export function toRecover(d: Pick<Decision, "eligible" | "paid_on" | "calculated" | "amount" | "waived" | "target" | "slabs"> & { recoveredIn: { amount: unknown }[] }, achieved: number): number {
  if (!d.eligible || !d.paid_on) return 0;
  const now = incentiveOn(Math.max(0, round2(achieved - Number(d.target))), d.slabs as unknown as Slab[]);
  const over = Math.min(Number(d.amount), Number(d.calculated) - now);
  return Math.max(0, round2(over - sum(d.recoveredIn, (r) => Number(r.amount)) - Number(d.waived)));
}

function decided(d: Decision | undefined, target: number | null, achieved: number, slabs: Slab[]) {
  const live = incentiveOn(target ? Math.max(0, round2(achieved - target)) : 0, slabs);
  if (!d) return { calculated: live, incentive: { id: null, state: target ? ("OPEN" as const) : ("NONE" as const), amount: live, reason: null, paid_on: null, decided_by: null, changed: false, recovered: 0, to_recover: 0, waived: 0 } };
  return {
    calculated: Number(d.calculated),
    incentive: {
      id: d.id,
      state: !d.eligible ? ("NOT_ELIGIBLE" as const) : d.paid_on ? ("PAID" as const) : ("ELIGIBLE" as const),
      amount: d.eligible ? Number(d.amount) : 0,
      reason: d.reason, paid_on: d.paid_on?.toISOString().slice(0, 10) ?? null, decided_by: d.decider?.name ?? null,
      changed: !d.paid_on && d.eligible && (Math.abs(Number(d.achieved) - achieved) >= 0.005 || Math.abs(Number(d.target) - (target ?? 0)) >= 0.005),
      recovered: sum(d.recovers, (r) => Number(r.amount)),
      to_recover: toRecover(d, achieved), waived: Number(d.waived),
    },
  };
}

/** Every CSM with a target in each of these months, then the rest as one row. `only` keeps to one person. */
export async function targetMonths(months: string[], only?: number): Promise<MonthRow[]> {
  const from = months[0]!, to = months[months.length - 1]!;
  const range = { gte: monthDate(from), lte: monthDate(to) };
  const [bills, targets, decisions, past, slabs] = await Promise.all([
    billsIn(monthSpan(from, to), only ? { created_by: only } : {}),
    prisma.csmTarget.findMany({ where: { from_month: { lte: monthDate(to) }, ...(only ? { user_id: only } : {}) }, select: { user_id: true, from_month: true, target: true, basis: true, order_target: true, user: { select: { name: true, branch: { select: { id: true, name: true } } } } }, orderBy: { from_month: "desc" } }),
    prisma.csmIncentive.findMany({ where: { month: range, ...(only ? { user_id: only } : {}) }, include: incentiveInclude }),
    prisma.csmPastMonth.findMany({ where: { month: range, ...(only ? { user_id: only } : {}) }, include: { user: { select: { branch: { select: { id: true, name: true } } } } } }),
    getSetting("csm_incentive_slabs"),
  ]);
  const people = new Map(targets.map((t) => [t.user_id, t.user]));
  const made = await ordersMade(monthSpan(from, to), [...new Set(targets.filter((t) => t.basis === "ORDERS").map((t) => t.user_id))]);
  const pastMonths = new Set(past.map((p) => monthKey(p.month)));
  const out: MonthRow[] = [];
  for (const month of months) {
    const rows: MonthRow[] = [];
    if (pastMonths.has(month)) {
      // The file is the whole of that month: the few bills made here in it are already in its totals.
      for (const p of past.filter((x) => monthKey(x.month) === month)) {
        const target = Number(p.target) || null, achieved = Number(p.billed), paid = p.paid === null ? null : Number(p.paid);
        const no = /not\s*eligible/i.test(p.remarks ?? "");
        const calculated = Number(p.incentive);
        rows.push({
          key: `past-${p.id}`, user_id: p.user_id, name: p.name, branch: p.user?.branch ?? null, month, basis: null, target, billed: achieved, credit: 0, achieved, ...progress(achieved, target, null),
          excess: target ? Math.max(0, round2(achieved - target)) : 0, calculated, past: true,
          incentive: { id: null, state: paid ? "PAID" : no ? "NOT_ELIGIBLE" : calculated > 0 ? "OPEN" : "NONE", amount: paid ?? (no ? 0 : calculated), reason: p.remarks, paid_on: null, decided_by: null, changed: false, recovered: 0, to_recover: 0, waived: 0 },
        });
      }
    } else {
      const mine = bills.filter((b) => b.month === month);
      for (const [user_id, { name, branch }] of people) {
        // The newest target that had started by this month; one of zero ends it.
        const set = targets.find((t) => t.user_id === user_id && monthKey(t.from_month) <= month);
        const target = Number(set?.target ?? 0) || null;
        const d = decisions.find((x) => x.user_id === user_id && monthKey(x.month) === month);
        if (!target && !d) continue;
        const own = mine.filter((b) => b.csm === user_id);
        const kept = d && isRemoved(month) ? d : null;
        const achieved = kept ? Number(kept.achieved) : sum(own, (b) => b.net);
        const goal = d?.paid_on ? Number(d.target) : target;
        // A decided month keeps its basis and its count of orders, whatever is made or cancelled later.
        const on = d ?? set;
        const orders = on?.basis === "ORDERS" && on.order_target ? { target: on.order_target, done: d ? (d.orders_done ?? 0) : made.filter((o) => o.csm === user_id && o.month === month).length } : null;
        rows.push({
          key: `${user_id}-${month}`, user_id, name, branch, month, basis: goal ? on!.basis : null, target: goal, billed: kept ? achieved : sum(own, (b) => b.billed), credit: kept ? 0 : sum(own, (b) => b.credit), achieved,
          ...progress(achieved, goal, orders), excess: goal ? Math.max(0, round2(achieved - goal)) : 0, past: false, ...decided(d, goal, achieved, slabs),
        });
      }
      if (!only) {
        const seen = new Set(rows.map((r) => r.user_id));
        const rest = mine.filter((b) => b.csm === null || !seen.has(b.csm));
        if (rest.length)
          rows.push({
            key: `house-${month}`, user_id: null, name: HOUSE_NAME, branch: null, month, basis: null, target: null, billed: sum(rest, (b) => b.billed), credit: sum(rest, (b) => b.credit), achieved: sum(rest, (b) => b.net),
            ...progress(0, null, null), excess: 0, past: false, ...decided(undefined, null, 0, slabs),
          });
      }
    }
    const last = (r: MonthRow) => Number(r.user_id === null && r.name.toLowerCase().startsWith(HOUSE_NAME.toLowerCase()));
    out.push(...rows.sort((a, b) => last(a) - last(b) || a.name.localeCompare(b.name)));
  }
  return out;
}

export const DECISIONS = ["BELOW", "OPEN", "AGAIN", "ELIGIBLE", "NOT_ELIGIBLE", "PAID"] as const;
/** What the Admin narrows the targets by, beside one CSM, on the page and in the Excel file (owner, 2027-01-02). */
export interface TargetFilter {
  q?: string;
  branch?: number;
  basis?: TargetBasis;
  reached?: boolean;
  decision?: (typeof DECISIONS)[number];
}

/** Where a month's decision stands. Nothing above the rupee target leaves nothing to decide. */
export function decisionOf(r: MonthRow): (typeof DECISIONS)[number] | null {
  const s = r.incentive.state;
  if (r.target === null) return null;
  if (s === "ELIGIBLE") return r.incentive.changed ? "AGAIN" : s;
  return s === "PAID" || s === "NOT_ELIGIBLE" ? s : r.excess > 0 ? "OPEN" : "BELOW";
}

/** The row of those without a target answers a search only: it is no CSM's and has no target. */
export const matchesTarget = (r: MonthRow, f: TargetFilter): boolean =>
  (!f.q || `${r.name} ${r.branch?.name ?? ""}`.toLowerCase().includes(f.q.trim().toLowerCase())) &&
  (!f.branch || r.branch?.id === f.branch) &&
  (!f.basis || r.basis === f.basis) &&
  (f.reached === undefined || (r.target !== null && r.reached === f.reached)) &&
  (!f.decision || decisionOf(r) === f.decision);

const pick = <T extends string>(v: unknown, from: readonly T[]) => from.find((x) => x === v);
/** The filters in an address, or nothing when none is set. */
export function targetFilterOf(q: Record<string, unknown>): TargetFilter | undefined {
  const branch = Number(q.branch);
  const f: TargetFilter = {
    q: typeof q.q === "string" && q.q.trim() ? q.q.trim().slice(0, 100) : undefined,
    branch: Number.isInteger(branch) && branch > 0 ? branch : undefined,
    basis: pick(q.basis, ["SALARY", "AMOUNT", "ORDERS"] as const),
    reached: q.reached === "yes" ? true : q.reached === "no" ? false : undefined,
    decision: pick(q.decision, DECISIONS),
  };
  return Object.values(f).some((v) => v !== undefined) ? f : undefined;
}

export const BASIS_LABEL: Record<TargetBasis, string> = { SALARY: "Salary Times", AMOUNT: "Amount", ORDERS: "Number Of Orders" };
const DECISION_LABEL: Record<(typeof DECISIONS)[number], string> = { BELOW: "Below Target", OPEN: "Not Decided", AGAIN: "Decide Again", ELIGIBLE: "Eligible", NOT_ELIGIBLE: "Not Eligible", PAID: "Paid" };
/** The filters in words, for the top of the Excel file. */
export async function targetFilterNote(f: TargetFilter): Promise<string> {
  const branch = f.branch ? await prisma.branch.findUnique({ where: { id: f.branch }, select: { name: true } }) : null;
  return [
    f.q && `Search: ${f.q}`, branch && `Branch: ${branch.name}`, f.basis && `Target By: ${BASIS_LABEL[f.basis]}`,
    f.reached !== undefined && (f.reached ? "Target Reached" : "Target Not Reached"), f.decision && `Decision: ${DECISION_LABEL[f.decision]}`,
  ].filter(Boolean).join("    ");
}

/** What of a person's paid incentives is still to come back, the oldest month first. */
export async function owedBack(tx: Prisma.TransactionClient, userId: number) {
  const paid = await tx.csmIncentive.findMany({ where: { user_id: userId, eligible: true, paid_on: { not: null } }, include: { recoveredIn: { select: { amount: true } } }, orderBy: { month: "asc" } });
  const out: { id: number; month: string; amount: number }[] = [];
  for (const d of paid) {
    const month = monthKey(d.month);
    if (isRemoved(month)) continue;
    const { start, end } = monthSpan(month);
    const inside = { gte: start, lt: end };
    const a = await tx.invoice.aggregate({
      where: { order: { created_by: userId, merged_into_id: null }, OR: [{ billing_date: inside }, { billing_date: null, created_at: inside }] },
      _sum: { bill_amount: true, credit_amount: true },
    });
    const amount = toRecover(d, round2(Number(a._sum.bill_amount ?? 0) - Number(a._sum.credit_amount ?? 0)));
    if (amount > 0) out.push({ id: d.id, month, amount });
  }
  return out;
}

export interface TopClient { client: string; billed: number; last_year: number; bills: number }

/** The clients billed most in a time, after credit notes and before tax, with the same time a year before. */
export async function topClients(from: string, to: string, csm?: number | number[] | null, take = 10): Promise<TopClient[]> {
  const order: Prisma.OrderWhereInput = csm ? { created_by: Array.isArray(csm) ? { in: csm } : csm } : {};
  const [now, before] = await Promise.all([billsIn(monthSpan(from, to), order), billsIn(monthSpan(addMonths(from, -12), addMonths(to, -12)), order)]);
  const total = (rows: BillRow[]) => {
    const m = new Map<string, { client: string; amount: number; bills: number }>();
    for (const b of rows) {
      const k = b.client.trim().toLowerCase();
      const x = m.get(k) ?? { client: b.client, amount: 0, bills: 0 };
      x.amount = round2(x.amount + b.net);
      x.bills++;
      m.set(k, x);
    }
    return m;
  };
  const last = total(before);
  return [...total(now)].filter(([, x]) => x.amount > 0).sort((a, b) => b[1].amount - a[1].amount || a[1].client.localeCompare(b[1].client)).slice(0, take)
    .map(([k, x]) => ({ client: x.client, billed: x.amount, bills: x.bills, last_year: last.get(k)?.amount ?? 0 }));
}
