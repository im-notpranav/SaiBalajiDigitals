import { shortNames } from "../utils/client-short-names";
import { lessBills } from "./bill-payments";
import { COST_LABEL, NO_OTHER_COSTS, officeCosts, otherCostsOf, SHARE_RATE, type OtherCosts } from "./order-costs";
import { expenseLabel } from "../utils/expense-labels";
import { billingFigures } from "../utils/order-billing";
import { OPEN_STATUSES } from "../utils/order-status";
import { isConfirmedLoss, itemAdjustment, itemBillable } from "../utils/order-totals";
import { redoUnbilled, isPrintable } from "../utils/redo";
import { payeeName } from "../utils/payment-payees";
import { currentBranch } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { istDay, monthLabel, monthsOf, pct, round2, type ReportRange } from "../utils/report-range";
import { add, baseRow, closedOrders, day, FREE_LABEL, inr, NORMAL, named, noteOf, orderWhere, REGISTER_INCLUDE, summary, table, type Register, type RegisterFilters, type RegisterOrder } from "./registers";
import type { Cell } from "./styled-xlsx";

/**
 * Profit & Loss (owner, 2026-12-28), for the Super Admin alone.
 *
 * An order's profit = its value before tax, less what was written off, less what its lines cost to
 * make, less what was paid on its payment requests. Free work earns nothing and still costs, so it
 * is a loss. An order counts in the month it closed; running orders are given apart, as they stand.
 * An order with a line whose cost is not known is left out of every total rather than flattered.
 *
 * Owner, 2026-12-29: a line item with no production cost costs its standard rate, unless that is 1,
 * which means no fixed rate. Transportation costs nothing by itself: it is paid through payment
 * requests. A reprint waiting or turned down earns nothing, and what was printed still costs.
 *
 * The company's profit also takes off the general expenses, the vehicles' fuel and the monthly costs.
 *
 * Owner, 2027-01-02: an order also costs the purchase bills on it, the material given to it and the
 * petty cash spent on it (order-costs.ts). A line whose cost comes to exactly 2 costs 70% of its
 * own amount. A line whose own item was given from stock costs that material, and is not charged
 * for making as well; where the stock item's cost is the same mark of 2, the line costs its 70%
 * and the material is left out.
 */

/** Where a cost goes that is of no branch: shown apart, and never split over the branches (owner, 2026-12-29). */
const HEAD_OFFICE = "Head office";

const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const DAY_MS = 86_400_000;

interface CostRate {
  from: string;
  rate: number;
  per_piece: boolean;
  /** No production cost is typed, so the line item's standard rate stands in. */
  standard_used?: boolean;
}
type CostRates = Map<string, CostRate[]>;

/** A standard rate of 1 is typed on line items that have no fixed rate. */
const NO_FIXED_RATE = 1;

async function costRates(): Promise<CostRates> {
  const media = await prisma.media.findMany({
    select: { name: true, per_piece: true, standard_rate: true, rate_varies: true, is_transport: true, productionRates: { orderBy: { effective_from: "asc" } } },
  });
  const out: CostRates = new Map();
  for (const m of media) {
    const standard = m.standard_rate == null || m.rate_varies ? NO_FIXED_RATE : Number(m.standard_rate);
    const rates: CostRate[] = m.is_transport
      ? [{ from: "", rate: 0, per_piece: false }]
      : m.productionRates.length
        ? m.productionRates.map((r) => ({ from: r.effective_from.toISOString().slice(0, 10), rate: Number(r.rate), per_piece: r.per_piece }))
        : standard !== NO_FIXED_RATE
          ? [{ from: "", rate: standard, per_piece: m.per_piece, standard_used: true }]
          : [];
    if (rates.length) out.set(nameKey(m.name), rates);
  }
  return out;
}

/** The rate in force on a day: the last one started by then, or the first one for an earlier order. */
const rateOn = (list: CostRate[] | undefined, on: string): CostRate | null => list?.filter((r) => r.from <= on).pop() ?? list?.[0] ?? null;

/** The share of its amount that a line marked with a cost of 2 costs. */
const SHARE = 70;

interface LineCost {
  rate: number;
  per_piece: boolean;
  cost: number;
  /** The cost is this many percent of the line's amount, and not units by rate. */
  share?: number;
  standard_used?: boolean;
  /** Its item was given from stock and costs as material, so making it costs nothing more. */
  from_stock?: boolean;
}

/** The amount of a line with its Extra or Less. Free work has one too: it is what was given up. */
const lineAmount = (i: Parameters<typeof itemAdjustment>[0]) => Math.max(0, round2(Number(i.amount) + (i.remarks === "Revised" ? 0 : itemAdjustment(i))));

/** What a line cost to make, or null when that is not known. */
function costAt(r: Pick<CostRate, "rate" | "per_piece" | "standard_used"> | null, line: Pick<Item, "qty" | "total_sft" | "amount" | "remarks" | "remarks_confirmed" | "adjustment_amount" | "original_amount" | "redo_kind" | "redo_state">): LineCost | null {
  if (!r) return null;
  const standard = r.standard_used ? { standard_used: true } : {};
  if (r.rate === SHARE_RATE) return { rate: r.rate, per_piece: r.per_piece, cost: round2((lineAmount(line) * SHARE) / 100), share: SHARE, ...standard };
  const units = Number(r.per_piece ? line.qty : line.total_sft);
  // A line sold by the piece with no size cannot be costed by the square foot.
  if (!units && r.rate > 0) return null;
  return { rate: r.rate, per_piece: r.per_piece, cost: round2(units * r.rate), ...standard };
}
const NO_COST: LineCost = { rate: 0, per_piece: false, cost: 0 };
const FROM_STOCK: LineCost = { ...NO_COST, from_stock: true };

/** Work made again that no one has agreed to pay for, beside the free kinds of the registers. */
const REDO_WAITING = "Reprint, not approved yet";
const WASTED = "Wasted reprint";
const UNPAID_KINDS = [...Object.values(FREE_LABEL), REDO_WAITING, WASTED];

type Item = RegisterOrder["items"][number];
const kindOf = (i: Item) => (i.redo_state === "REJECTED" ? WASTED : i.redo_state === "PENDING" ? REDO_WAITING : isConfirmedLoss(i) ? FREE_LABEL[i.remarks!]! : NORMAL);
const incomeOf = (i: Item) => (redoUnbilled(i) ? 0 : itemBillable(i));
/** Waiting for approval and not printed: it has cost nothing so far. */
const notMade = (i: Item) => i.redo_state === "PENDING" && !i.production_completed && !isPrintable(i);

/** Costs typed on an order's own lines, by line. Each stands in place of the usual cost (owner, 2026-12-29). */
type OwnCosts = Map<number, { rate: number; per_piece: boolean }>;
async function ownCostsOf(orderIds: number[]): Promise<OwnCosts> {
  const rows = await prisma.orderItemCost.findMany({ where: { orderItem: { order_id: { in: orderIds } } } });
  return new Map(rows.map((r) => [r.order_item_id, { rate: Number(r.rate), per_piece: r.per_piece }]));
}

const PAID = ["PAID", "CLOSED"] as const;
/** What a paid request cost in the end. `paid_amount` already has later extras in and returned money out. */
const spent = (p: { paid_amount: unknown; amount: unknown }) => Number(p.paid_amount ?? p.amount);

async function paymentsOf(orderIds: number[]) {
  const rows = await prisma.paymentRequest.findMany({
    where: { order_id: { in: orderIds }, status: { in: [...PAID, "PAYMENT_PENDING"] } },
    include: { requester: { select: { name: true } }, payee: { select: { name: true } } },
    orderBy: { created_at: "asc" },
  });
  // What paid a purchase bill costs there, on the bill's own order or in stock, and only the rest here.
  const rest = await lessBills("request", rows.map((p) => p.id));
  const by = new Map<number, { id: number; to: string; what: string; purpose: string; amount: number; paid: boolean; on: string }[]>();
  for (const p of rows) {
    const paid = p.status !== "PAYMENT_PENDING";
    const amount = paid ? rest(p.id, spent(p)) : Number(p.amount);
    if (!amount && spent(p)) continue;
    by.set(p.order_id, [...(by.get(p.order_id) ?? []), { id: p.id, to: payeeName(p), what: expenseLabel(p.category), purpose: p.purpose, amount, paid, on: istDay(p.paid_at ?? p.status_changed_at) }]);
  }
  return by;
}
type Payment = Awaited<ReturnType<typeof paymentsOf>> extends Map<number, infer P> ? P : never;

/** Nothing was made on the line itself: it is carried, never printed, or its order is a lump sum or cancelled. */
const costsNothing = (o: RegisterOrder, i: Item) => i.is_transport || o.is_lump_sum || notMade(i) || (!!o.cancelled_at && !i.production_completed);

/**
 * Lines whose own item was given from stock (owner, 2027-01-02). The two are one thing, so only one
 * of them costs: the material, or 70% of the line where the stock item's cost is the mark of 2.
 */
function settleStock(o: RegisterOrder, other: OtherCosts) {
  const made = new Set(o.items.filter((i) => !costsNothing(o, i)).map((i) => nameKey(i.media)));
  const share = new Set(other.given.filter((g) => g.at_share && made.has(nameKey(g.name))).map((g) => nameKey(g.name)));
  const names = new Set(other.given.map((g) => nameKey(g.name)).filter((n) => !share.has(n)));
  const left = new Set(other.given.filter((g) => share.has(nameKey(g.name))).map((g) => g.key));
  /** What the material of a line came to: its item's, divided over the lines of that name by quantity. */
  const material = new Map<number, number | null>();
  for (const name of names) {
    const lines = o.items.filter((i) => nameKey(i.media) === name);
    const qty = add(lines, (i) => Number(i.qty));
    const rows = other.given.filter((g) => nameKey(g.name) === name).map((g) => other.rows.find((r) => r.key === g.key));
    const whole = rows.some((r) => !r) ? null : add(rows, (r) => r!.amount);
    let used = 0;
    lines.forEach((i, at) => {
      const part = whole === null ? null : at === lines.length - 1 ? round2(whole - used) : round2(qty ? (whole * Number(i.qty)) / qty : 0);
      used = round2(used + (part ?? 0));
      material.set(i.id, part);
    });
  }
  return { share, names, material, other: { ...other, rows: other.rows.filter((r) => !left.has(r.key)) } };
}

function profitRow(o: RegisterOrder, short: (n: string) => string, rates: CostRates, own: OwnCosts, payments: Payment, found: OtherCosts = NO_OTHER_COSTS) {
  const b = baseRow(o, short);
  const { share, names, material: byLine, other } = settleStock(o, found);
  const lines = o.items.map((i) => {
    const usual = i.is_transport ? NO_COST : rateOn(rates.get(nameKey(i.media)), b.order_date);
    const name = nameKey(i.media);
    return {
      material: byLine.get(i.id) === undefined ? 0 : byLine.get(i.id)!,
      id: i.id, own: own.has(i.id), usual: usual && { rate: usual.rate, per_piece: usual.per_piece, ...("standard_used" in usual && usual.standard_used ? { standard_used: true } : {}) },
      media: i.media, qty: Number(i.qty), sft: Number(i.total_sft), income: o.cancelled_at ? 0 : incomeOf(i), kind: kindOf(i),
      // A lump-sum order makes nothing: its costs are its payments. A cancelled one cost what was printed.
      cost: names.has(name) ? FROM_STOCK : share.has(name) && !costsNothing(o, i) ? costAt({ rate: SHARE_RATE, per_piece: false }, i) : o.cancelled_at && !i.production_completed ? NO_COST : own.has(i.id) ? costAt(own.get(i.id)!, i) : o.is_lump_sum || notMade(i) ? NO_COST : costAt(usual, i),
    };
  });
  const missing = [...new Set([...lines.filter((l) => !l.cost).map((l) => l.media), ...other.missing])];
  // What was written off may hold tax, which was never income.
  const m = billingFigures(o);
  const written = Math.min(m.value + m.tax - m.credited, Number(o.write_off_amount ?? 0));
  const write_off = m.value > 0 ? round2((written * m.value) / (m.value + m.tax)) : 0;
  const income = o.cancelled_at ? 0 : round2(m.value - m.credited - write_off);
  const production = add(lines, (l) => l.cost?.cost ?? 0);
  const paid = add(payments.filter((p) => p.paid), (p) => p.amount);
  const expected = add(payments.filter((p) => !p.paid), (p) => p.amount);
  const spentOn = (kind: keyof typeof COST_LABEL) => add(other.rows.filter((x) => x.kind === kind), (x) => x.amount);
  const [purchases, material, petty] = [spentOn("PURCHASE"), spentOn("MATERIAL"), spentOn("PETTY")];
  const expenses = round2(production + paid + purchases + material + petty);
  const profit = missing.length ? null : round2(income - expenses);
  return {
    row: { ...b, branch_name: o.branch?.name ?? HEAD_OFFICE, income, write_off, production, payments: paid, purchases, material, petty, expected, expenses, profit, margin: profit == null || income <= 0 ? null : pct(profit, income), missing },
    lines,
    others: other.rows,
  };
}
/** All a line cost: making it, or the material given for it. Null when that is not known. */
const wholeCost = (l: { cost: LineCost | null; material: number | null }) => (l.cost && l.material !== null ? round2(l.cost.cost + l.material) : null);
type Row = ReturnType<typeof profitRow>["row"];

const totalsOf = (rows: Row[]) => {
  const known = rows.filter((r) => r.profit != null);
  const up = known.filter((r) => r.profit! >= 0);
  const down = known.filter((r) => r.profit! < 0);
  return {
    orders: known.length,
    income: add(known, (r) => r.income),
    write_off: add(known, (r) => r.write_off),
    production: add(known, (r) => r.production),
    payments: add(known, (r) => r.payments),
    purchases: add(known, (r) => r.purchases),
    material: add(known, (r) => r.material),
    petty: add(known, (r) => r.petty),
    expected: add(known, (r) => r.expected),
    expenses: add(known, (r) => r.expenses),
    order_profit: add(known, (r) => r.profit!),
    profit_orders: up.length,
    profit_sum: add(up, (r) => r.profit!),
    loss_orders: down.length,
    loss_sum: add(down, (r) => -r.profit!),
    left_out: rows.length - known.length,
    left_out_value: add(rows.filter((r) => r.profit == null), (r) => r.income),
  };
};

/** In the order they are shown. */
const COMPANY_KINDS = ["General expenses", "Petty cash", "Purchases", "Material given out", "Vehicle fuel", "Monthly costs"];

/** Costs of the company that belong to no client's order. */
async function companyCosts(r: ReportRange) {
  const monthStart = new Date(`${r.from.slice(0, 7)}-01T00:00:00Z`);
  const [general, fuel, fixed, office] = await Promise.all([
    prisma.paymentRequest.findMany({
      where: { order: { is_general: true }, status: { in: [...PAID] }, paid_at: { gte: r.start, lt: r.end } },
      include: { order: { select: { order_no: true, client_name: true } }, requester: { select: { name: true, branch: { select: { name: true } } } }, payee: { select: { name: true } } },
    }),
    prisma.fuelFill.findMany({ where: { filled_on: { gte: r.dateFrom, lte: r.dateTo } }, select: { filled_on: true, amount: true, litres: true, vehicle: { select: { reg_no: true, branch: { select: { name: true } } } } } }),
    prisma.overheadCost.findMany({ where: { month: { gte: monthStart, lte: r.dateTo } }, include: { branch: { select: { name: true } } } }),
    officeCosts(r),
  ]);
  const rest = await lessBills("request", general.map((p) => p.id));
  return [
    ...office.map((x) => ({ ...x, branch: x.branch ?? HEAD_OFFICE })),
    ...general.map((p) => ({ branch: p.requester?.branch?.name ?? HEAD_OFFICE, kind: "General expenses", on: istDay(p.paid_at!), what: `${p.order.client_name} (${p.order.order_no})`, detail: [payeeName(p), p.purpose].filter(Boolean).join(": "), amount: rest(p.id, spent(p)) })).filter((x) => x.amount),
    ...fuel.map((x) => ({ branch: x.vehicle.branch?.name ?? HEAD_OFFICE, kind: "Vehicle fuel", on: x.filled_on.toISOString().slice(0, 10), what: x.vehicle.reg_no, detail: `${Number(x.litres)} litres`, amount: Number(x.amount) })),
    ...fixed.map((x) => {
      // A month only partly inside the dates counts by its days.
      const days = new Date(Date.UTC(x.month.getUTCFullYear(), x.month.getUTCMonth() + 1, 0)).getUTCDate();
      const first = Math.max(x.month.getTime(), r.dateFrom.getTime());
      const last = Math.min(x.month.getTime() + (days - 1) * DAY_MS, r.dateTo.getTime());
      const inside = Math.round((last - first) / DAY_MS) + 1;
      return { branch: x.branch?.name ?? HEAD_OFFICE, kind: "Monthly costs", on: x.month.toISOString().slice(0, 10), what: x.label, detail: inside < days ? `${inside} of ${days} days` : (x.note ?? ""), amount: round2((Number(x.amount) * inside) / days) };
    }),
  ].sort((a, b) => b.on.localeCompare(a.on));
}

export async function profitAndLoss(r: ReportRange, f: RegisterFilters): Promise<Register> {
  const [closed, open, rates, short, costs] = await Promise.all([
    closedOrders(r, f).then((xs) => xs.filter((x) => !x.o.merged_into_id)),
    prisma.order.findMany({ where: { ...orderWhere(f), status: { in: OPEN_STATUSES }, merged_into_id: null }, include: REGISTER_INCLUDE, orderBy: [{ date: "desc" }, { id: "desc" }] }).then(named),
    costRates(),
    shortNames(),
    companyCosts(r),
  ]);
  const ids = [...closed.map((c) => c.o.id), ...open.map((o) => o.id)];
  const [payments, own, others] = await Promise.all([paymentsOf(ids), ownCostsOf(ids), otherCostsOf(ids)]);
  const done = closed.flatMap(({ o, on }) => {
    const p = profitRow(o, short, rates, own, payments.get(o.id) ?? [], others.get(o.id));
    // A cancelled order earned nothing. It is here only for what was already spent on it.
    if (o.cancelled_at && !p.row.expenses && !p.row.missing.length) return [];
    return [{ ...p, row: { ...p.row, closed_on: istDay(on) } }];
  });
  const rows = done.map((d) => d.row);
  const running = open.map((o) => profitRow(o, short, rates, own, payments.get(o.id) ?? [], others.get(o.id)).row);
  const known = done.filter((d) => d.row.profit != null);

  // Company costs belong to no CSM or client, so a filtered report stops at the orders' profit.
  const whole = !f.csm && !f.client;
  const company = whole ? COMPANY_KINDS.map((kind) => ({ kind, amount: add(costs.filter((c) => c.kind === kind), (c) => c.amount) })) : [];
  const company_total = add(company, (c) => c.amount);
  const t = totalsOf(rows);
  const totals = { ...t, company: company_total, all_expenses: round2(t.expenses + company_total), net: round2(t.order_profit - company_total) };

  const by_month = monthsOf(r).map((m) => {
    const xs = known.filter((d) => d.row.closed_on.startsWith(m)).map((d) => d.row);
    const own = whole ? add(costs.filter((c) => c.on.startsWith(m)), (c) => c.amount) : 0;
    const profit = add(xs, (x) => x.profit!);
    return { label: monthLabel(m), orders: xs.length, income: add(xs, (x) => x.income), expenses: round2(add(xs, (x) => x.expenses) + own), net: round2(profit - own) };
  });
  const gather = (by: (x: Row) => string) => {
    const m = new Map<string, Row[]>();
    for (const { row } of known) m.set(by(row), [...(m.get(by(row)) ?? []), row]);
    return [...m].map(([name, xs]) => ({ name, orders: xs.length, income: add(xs, (x) => x.income), expenses: add(xs, (x) => x.expenses), profit: add(xs, (x) => x.profit!) })).sort((a, b) => b.profit - a.profit);
  };
  const by_client = gather((x) => x.client).map((c) => ({ ...c, short: short(c.name) }));
  const by_csm = gather((x) => x.csm);
  // Each branch's orders with the costs of that branch. Head office's own costs are a row of their own.
  const branches = await prisma.branch.findMany({ where: { is_active: true }, select: { name: true }, orderBy: { id: "asc" } });
  const by_branch =
    branches.length < 2 || currentBranch() !== null
      ? []
      : [...new Set([...branches.map((b) => b.name), ...known.map((d) => d.row.branch_name), ...(whole ? costs.map((c) => c.branch) : []), ...(whole ? [HEAD_OFFICE] : [])])]
          .sort((a, b) => Number(a === HEAD_OFFICE) - Number(b === HEAD_OFFICE))
          .map((name) => {
            const xs = known.filter((d) => d.row.branch_name === name).map((d) => d.row);
            const own = whole ? add(costs.filter((c) => c.branch === name), (c) => c.amount) : 0;
            const income = add(xs, (x) => x.income);
            const expenses = round2(add(xs, (x) => x.expenses) + own);
            return { name, orders: xs.length, income, expenses, profit: round2(income - expenses) };
          });
  const lines = known.flatMap((d) => d.lines);
  const by_media = [...new Set(lines.map((l) => l.media))]
    .map((media) => {
      const xs = lines.filter((l) => l.media === media);
      const income = add(xs, (l) => l.income);
      const cost = add(xs, (l) => wholeCost(l)!);
      return { media, lines: xs.length, sft: add(xs, (l) => l.sft), qty: add(xs, (l) => l.qty), income, cost, profit: round2(income - cost) };
    })
    .sort((a, b) => b.profit - a.profit);
  const free = UNPAID_KINDS
    .map((kind) => {
      const xs = lines.filter((l) => l.kind === kind);
      return { kind, lines: xs.length, cost: add(xs, (l) => wholeCost(l)!) };
    })
    .filter((x) => x.lines);
  const missingOrders = new Map<string, number>();
  for (const x of [...rows, ...running]) for (const m of x.missing) missingOrders.set(m, (missingOrders.get(m) ?? 0) + 1);
  const missing = [...missingOrders].map(([media, orders]) => ({ media, orders })).sort((a, b) => b.orders - a.orders);

  const note = await noteOf(f, r);
  const title = "Sai Balaji Digitals - Profit & Loss (confidential)";
  const PL_COLS: [string, number, boolean?][] = [["Order No", 14], ["Order date", 13], ["Client", 30, true], ["CSM", 18, true], ["Kind of work", 22, true], ["Income", 17], ["Written off", 15], ["Cost to make", 17], ["Payments", 16], ["Purchases", 16], ["Material given", 16], ["Petty cash", 16], ["All expenses", 17], ["Profit or loss", 17], ["Margin %", 10], ["Result", 14], ["Cost missing for", 30, true]];
  const plCells = (x: Row): Cell[] => [x.order_no, day(x.order_date), x.client, x.csm, x.cases.join(", "), inr(x.income), inr(x.write_off), inr(x.production), inr(x.payments), inr(x.purchases), inr(x.material), inr(x.petty), inr(x.expenses), x.profit == null ? "" : inr(x.profit), x.margin ?? "", { text: x.profit == null ? "Cost missing" : x.profit < 0 ? "Loss" : "Profit", fill: x.profit == null ? "grey" : x.profit < 0 ? "red" : "green" }, x.missing.join(", ")];
  /** One row per order. As on the screen, the total leaves out the orders whose cost is missing. */
  const plSheet = <T extends Row>(name: string, sub: string, list: T[], closedOn?: (x: T) => string) => {
    const cells = (x: T): Cell[] => (closedOn ? [x.order_no, day(closedOn(x)), ...plCells(x).slice(1)] : plCells(x));
    const cols = closedOn ? [PL_COLS[0]!, ["Closed on", 13] as [string, number], ...PL_COLS.slice(1)] : PL_COLS;
    const sums = [5, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => (closedOn ? n + 1 : n));
    return table(name, title, sub, cols, list.map(cells), sums, 1, list.filter((x) => x.profit != null).map(cells));
  };
  return {
    data: { totals, whole, company, company_rows: whole ? costs : [], by_month, by_branch, by_client, by_csm, by_media, free, missing, rows, running: { totals: totalsOf(running), rows: running } },
    sheets: [
      summary(title, note, [
        ["Income from closed orders, before tax", inr(totals.income)], ["Cost to make", inr(totals.production)], ["Payments on those orders", inr(totals.payments)], ["Purchases on those orders", inr(totals.purchases)], ["Material given to those orders", inr(totals.material)], ["Petty cash on those orders", inr(totals.petty)], ["Profit from orders", inr(totals.order_profit)],
        ...company.map((c): [string, Cell] => [c.kind, inr(c.amount)]),
        ["All expenses", inr(totals.all_expenses)], [totals.net < 0 ? "Net loss" : "Net profit", inr(totals.net)],
        ["Orders in profit", totals.profit_orders], ["Total of their profit", inr(totals.profit_sum)], ["Orders in loss", totals.loss_orders], ["Total of their loss", inr(totals.loss_sum)],
        ["Written off (already out of income)", inr(totals.write_off)], ["Cost of free work", inr(add(free, (x) => x.cost))], ["Orders left out, cost missing", totals.left_out], ["Income of those orders", inr(totals.left_out_value)],
      ]),
      plSheet("Closed orders", `${note}    An order whose cost is missing is not in the total or the summary.`, rows, (x) => x.closed_on),
      table("Order lines", title, note, [["Order No", 14], ["Client", 30, true], ["Line item", 30, true], ["Kind of work", 18], ["Qty", 9], ["SFT", 11], ["Cost rate", 13], ["Charged by", 15], ["Cost to make", 17], ["Income", 17], ["Note", 20]],
        done.flatMap((d) => d.lines.map((l): Cell[] => [d.row.order_no, d.row.client, l.media, l.kind, l.qty, l.sft, l.cost?.from_stock ? "" : l.cost ? inr(l.cost.rate) : "Missing", l.cost ? (l.cost.from_stock ? "From stock" : l.cost.share ? `${l.cost.share}% of amount` : l.cost.per_piece ? "Piece" : "Sq ft") : "", l.cost ? inr(l.cost.cost) : "", inr(l.income), l.cost?.standard_used ? "Standard rate used" : ""])), [4, 5, 8, 9]),
      table("Order payments", title, note, [["Order No", 14], ["Client", 30, true], ["Paid to", 24, true], ["Expense", 20, true], ["Purpose", 40, true], ["Date", 13], ["Amount", 16], ["State", 14]],
        rows.flatMap((x) => (payments.get(x.order_id) ?? []).map((p): Cell[] => [x.order_no, x.client, p.to, p.what, p.purpose, day(p.on), inr(p.amount), p.paid ? "Paid" : "Expected"])), [6]),
      table("Order purchases", title, `${note}    Purchase bills, material given and petty cash. A bill paid from petty cash or a payment request counts once.`, [["Order No", 14], ["Client", 30, true], ["Expense", 18], ["What", 30, true], ["Detail", 44, true], ["Date", 13], ["Amount", 16]],
        done.flatMap(({ row: x, others: spentOn }) => spentOn.map((c): Cell[] => [x.order_no, x.client, COST_LABEL[c.kind], c.what, c.detail, day(c.on), inr(c.amount)])), [6]),
      ...(whole ? [table("Company costs", title, note, [["Kind", 20], ["Date", 13], ["What", 34, true], ["Detail", 40, true], ["Amount", 17], ...(by_branch.length ? [["Branch", 16] as [string, number]] : [])], costs.map((c) => [c.kind, day(c.on), c.what, c.detail, inr(c.amount), ...(by_branch.length ? [c.branch] : [])]), [4])] : []),
      ...(by_branch.length ? [table("By branch", title, `${note}    Costs of no branch are under Head office and are not split.`, [["Branch", 24, true], ["Orders", 9], ["Income", 17], ["Expenses", 17], ["Profit or loss", 17]], by_branch.map((b) => [b.name, b.orders, inr(b.income), inr(b.expenses), inr(b.profit)]), [1, 2, 3, 4])] : []),
      table("By line item", title, note, [["Line item", 32, true], ["Lines", 9], ["SFT", 12], ["Qty", 10], ["Income", 17], ["Cost to make", 17], ["Profit or loss", 17]], by_media.map((m) => [m.media, m.lines, m.sft, m.qty, inr(m.income), inr(m.cost), inr(m.profit)]), [1, 2, 3, 4, 5, 6]),
      table("By client", title, note, [["Client", 34, true], ["Orders", 9], ["Income", 17], ["Expenses", 17], ["Profit or loss", 17]], by_client.map((c) => [c.name, c.orders, inr(c.income), inr(c.expenses), inr(c.profit)]), [1, 2, 3, 4]),
      table("Free work", title, note, [["Reason", 24, true], ["Lines", 9], ["Cost to make", 17]], free.map((x) => [x.kind, x.lines, inr(x.cost)]), [1, 2]),
      plSheet("Running, not final", "Open orders as they stand today. Not in the summary.", running),
      table("Costs missing", title, "Type these under Production costs, and those of stock items under Stock.", [["Line item", 36, true], ["Orders waiting for it", 18]], missing.map((m) => [m.media, m.orders])),
    ],
  };
}

/** What each line of these orders cost to make, or null when that is not known. For the Super Admin alone. */
export async function lineCosts(orders: RegisterOrder[]): Promise<Map<number, number | null>> {
  const ids = orders.map((o) => o.id);
  const [rates, own, others] = await Promise.all([costRates(), ownCostsOf(ids), otherCostsOf(ids)]);
  return new Map(orders.flatMap((o) => profitRow(o, (n) => n, rates, own, [], others.get(o.id)).lines.map((l) => [l.id, wholeCost(l)] as const)));
}

/** One order's lines and payments with their cost, for the row that opens. */
export async function orderProfit(id: number) {
  const o = await prisma.order.findUnique({ where: { id }, include: REGISTER_INCLUDE });
  if (!o || o.is_general) return null;
  const [rates, short, payments, own, others] = await Promise.all([costRates(), shortNames(), paymentsOf([id]), ownCostsOf([id]), otherCostsOf([id])]);
  const { row, lines, others: spentOn } = profitRow(o, short, rates, own, payments.get(id) ?? [], others.get(id));
  return { row, lines, payments: payments.get(id) ?? [], others: spentOn };
}

/**
 * The expenses box on an order (owner, 2026-12-29). Every admin sees the payments and how the work
 * divides: billed, reprint, free of cost and so on. `profit` is added for the Super Admin alone.
 * Purchases and petty cash are for everyone who sees the box (owner, 2027-01-02); what the material
 * given came to is worked out from the cost of stock, so it is for an Admin and not an overseer.
 */
export async function orderExpenses(id: number, full: boolean, stockCost: boolean) {
  const o = await prisma.order.findUnique({ where: { id }, include: REGISTER_INCLUDE });
  if (!o || o.is_general) return null;
  const [paidOn, othersOn] = await Promise.all([paymentsOf([id]), otherCostsOf([id])]);
  const payments = paidOn.get(id) ?? [];
  const others = settleStock(o, othersOn.get(id) ?? NO_OTHER_COSTS).other.rows.filter((x) => stockCost || x.kind !== "MATERIAL");
  const profit = full ? await orderProfit(id) : null;
  const costOf = new Map((profit?.lines ?? []).map((l) => [l.id, wholeCost(l)]));
  const division = [NORMAL, ...UNPAID_KINDS].flatMap((kind) => {
    const xs = o.items.filter((i) => kindOf(i) === kind);
    if (!xs.length) return [];
    const costs = xs.map((i) => costOf.get(i.id) ?? null);
    return [{
      kind, billed: kind === NORMAL, lines: xs.length, qty: add(xs, (i) => Number(i.qty)), sft: add(xs, (i) => Number(i.total_sft)),
      // What the work is worth at its rate. For free work this is the amount given up.
      worth: add(xs, (i) => (kind === NORMAL ? incomeOf(i) : Number(i.amount))),
      ...(full ? { cost: costs.some((c) => c == null) ? null : add(costs, (c) => c!) } : {}),
    }];
  });
  const sums = new Map<string, number>();
  for (const p of payments) if (p.paid) sums.set(p.what, round2((sums.get(p.what) ?? 0) + p.amount));
  return {
    division,
    by_expense: [...sums].map(([what, amount]) => ({ what, amount })).sort((a, b) => b.amount - a.amount),
    paid: add(payments.filter((p) => p.paid), (p) => p.amount),
    expected: add(payments.filter((p) => !p.paid), (p) => p.amount),
    others: others.map(({ kind, twice, ...x }) => ({ ...x, label: COST_LABEL[kind], ...(stockCost && twice ? { twice } : {}) })),
    // Only whoever can link the two, and can set the cost of a stock item is told that one is missing.
    unpriced: stockCost ? (othersOn.get(id)?.missing ?? []) : [],
    total: round2(add(payments.filter((p) => p.paid), (p) => p.amount) + add(others, (x) => x.amount)),
    ...(profit ? { profit } : {}),
  };
}
