import type { Prisma, StockUnit } from "@prisma/client";
import { acrossBranches } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { round2, type ReportRange } from "../utils/report-range";
import { lessBills, maybeTwice, type Payer } from "./bill-payments";
import { quantity } from "./inventory";
import { costOf, particularsOf } from "./petty-cash";

/**
 * What an order cost beside its lines and its payment requests (owner, 2027-01-02): the purchase
 * bills on it, the material given to it less what came back, and the petty cash spent on it. The
 * same for what was bought, given and spent for the office, which is the company's own cost.
 *
 * Nothing is counted twice:
 *  - a bill of an order is its expense at once, and its material makes no stock moves;
 *  - material bought for stock costs nothing until it is given out, at the cost the item had then;
 *  - a bill paid from petty cash or through a payment request is in that book as well. The bill says
 *    which one it was (services/bill-payments.ts): it counts on the bill, and that much less there.
 */

export const COST_LABEL = { PURCHASE: "Purchases", MATERIAL: "Material given", PETTY: "Petty cash" } as const;
export interface OtherCost {
  key: string;
  kind: keyof typeof COST_LABEL;
  what: string;
  detail: string;
  amount: number;
  on: string;
  /** Of a purchase bill: the bill, and the payment it may be counted twice with. */
  bill_id?: number;
  twice?: Payer;
}
/** Material an order kept. `at_share` is material whose cost of 2 only marks the line as one that costs a share of its amount. */
export interface Given {
  key: string;
  name: string;
  at_share: boolean;
}
export interface OtherCosts {
  rows: OtherCost[];
  given: Given[];
  /** Material given out whose cost nobody has set, so the order's cost is not known. */
  missing: string[];
}
export const NO_OTHER_COSTS: OtherCosts = { rows: [], given: [], missing: [] };

/** A cost of exactly 2 is how the owner marks work that costs a share of what it is sold for (2027-01-02). */
export const SHARE_RATE = 2;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const BILL = { id: true, order_id: true, bill_date: true, bill_no: true, amount: true, branch_id: true, petty_entry_id: true, payment_request_id: true, supplier: { select: { name: true } }, branch: { select: { name: true } } } satisfies Prisma.PurchaseBillSelect;
const ENTRY = { id: true, order_id: true, day: true, category: true, details: true, person_name: true, branch: { select: { name: true } }, moves: { select: { kind: true, amount: true } } } satisfies Prisma.PettyEntrySelect;

/** The purchases, material and petty cash of these orders, by order. */
export async function otherCostsOf(orderIds: number[]): Promise<Map<number, OtherCosts>> {
  const where = { order_id: { in: orderIds } };
  // The orders are already the ones this person may see; what was spent on them counts from any branch.
  const [bills, moves, entries] = await acrossBranches(async () =>
    Promise.all([
      prisma.purchaseBill.findMany({ where, select: BILL, orderBy: [{ bill_date: "asc" }, { id: "asc" }] }),
      prisma.stockMove.findMany({ where: { ...where, kind: { in: ["OUT", "RETURN"] } }, select: { order_id: true, kind: true, day: true, total: true, cost_rate: true, item: { select: { id: true, name: true, unit: true } } }, orderBy: [{ day: "asc" }, { id: "asc" }] }),
      prisma.pettyEntry.findMany({ where, select: ENTRY, orderBy: [{ day: "asc" }, { id: "asc" }] }),
    ]),
  );
  const out = new Map<number, OtherCosts>();
  const of = (id: number) => {
    const o = out.get(id) ?? { rows: [], given: [], missing: [] };
    out.set(id, o);
    return o;
  };
  const [rest, twice] = await Promise.all([lessBills("petty", entries.map((e) => e.id)), twiceOf(bills.map((b) => ({ ...b, office: false })))]);
  const petty = entries.map((e) => ({ e, amount: rest(e.id, costOf(e.moves).net) }));
  for (const b of bills)
    of(b.order_id!).rows.push({
      key: `b${b.id}`, kind: "PURCHASE", what: b.supplier.name, on: isoDay(b.bill_date), amount: Number(b.amount), bill_id: b.id, ...(twice.has(b.id) ? { twice: twice.get(b.id)! } : {}),
      detail: [`Bill ${b.bill_no}`, b.petty_entry_id ? "paid from petty cash" : b.payment_request_id ? "paid through a payment request" : ""].filter(Boolean).join(", "),
    });
  const given = new Map<string, { order: number; name: string; unit: StockUnit; total: number; amount: number | null; at_share: boolean; on: string }>();
  for (const m of moves) {
    const k = `${m.order_id} ${m.item.id}`;
    const g = given.get(k) ?? { order: m.order_id!, name: m.item.name, unit: m.item.unit, total: 0, amount: 0, at_share: true, on: isoDay(m.day) };
    const n = (m.kind === "OUT" ? 1 : -1) * Number(m.total);
    g.total = round2(g.total + n);
    g.amount = g.amount === null || m.cost_rate === null ? null : round2(g.amount + n * Number(m.cost_rate));
    if (Number(m.cost_rate) !== SHARE_RATE) g.at_share = false;
    given.set(k, g);
  }
  for (const [k, g] of given) {
    // All of it came back, whatever it costs.
    if (!g.total) continue;
    of(g.order).given.push({ key: `m${k}`, name: g.name, at_share: g.at_share });
    if (g.amount === null) of(g.order).missing.push(`${g.name} (stock item)`);
    else of(g.order).rows.push({ key: `m${k}`, kind: "MATERIAL", what: g.name, detail: `${quantity(g.total, g.unit)} used`, amount: g.amount, on: g.on });
  }
  for (const { e, amount } of petty) if (amount) of(e.order_id!).rows.push({ key: `p${e.id}`, kind: "PETTY", what: e.person_name, detail: particularsOf(e.category, e.details), amount, on: isoDay(e.day) });
  return out;
}

const twiceOf = (bills: (BillRow & { office: boolean })[]) =>
  maybeTwice(bills.map((b) => ({ id: b.id, amount: Number(b.amount), order_id: b.order_id, office: b.office, branch_id: b.branch_id, day: isoDay(b.bill_date), linked: !!(b.petty_entry_id ?? b.payment_request_id) })));
type BillRow = Prisma.PurchaseBillGetPayload<{ select: typeof BILL }>;

/**
 * The office's own: petty cash, purchases and material on a general number or on no order. A bill
 * whose material went into stock is no cost here: that material costs when it is given out. What
 * paid a bill is taken off where it was paid, so a stock bill paid from petty cash is no cost there
 * either.
 */
export async function officeCosts(r: ReportRange) {
  const office = { OR: [{ order_id: null }, { order: { is: { is_general: true } } }] };
  const day = { gte: r.dateFrom, lte: r.dateTo };
  const [bills, entries, moves] = await Promise.all([
    prisma.purchaseBill.findMany({ where: { bill_date: day, lines: { none: {} }, AND: [office] }, select: BILL, orderBy: [{ bill_date: "asc" }, { id: "asc" }] }),
    prisma.pettyEntry.findMany({ where: { day, AND: [office] }, select: ENTRY, orderBy: [{ day: "asc" }, { id: "asc" }] }),
    prisma.stockMove.findMany({ where: { kind: { in: ["OUT", "RETURN"] }, day, AND: [office] }, select: { id: true, kind: true, day: true, total: true, cost_rate: true, item: { select: { name: true } }, order: { select: { client_name: true, order_no: true } }, branch: { select: { name: true } } } }),
  ]);
  const rest = await lessBills("petty", entries.map((e) => e.id));
  return [
    ...entries.map((e) => ({ branch: e.branch?.name ?? null, kind: "Petty cash", on: isoDay(e.day), what: e.person_name, detail: particularsOf(e.category, e.details), amount: rest(e.id, costOf(e.moves).net) })).filter((e) => e.amount),
    ...bills.map((b) => ({ branch: b.branch?.name ?? null, kind: "Purchases", on: isoDay(b.bill_date), what: b.supplier.name, detail: `Bill ${b.bill_no}`, amount: Number(b.amount) })),
    ...moves.map((m) => ({ branch: m.branch?.name ?? null, kind: "Material given out", on: isoDay(m.day), what: m.item.name, detail: [m.order ? `${m.order.client_name} (${m.order.order_no})` : "", m.cost_rate === null ? "cost not set" : ""].filter(Boolean).join(", "), amount: round2((m.kind === "OUT" ? 1 : -1) * Number(m.total) * Number(m.cost_rate ?? 0)) })),
  ];
}
