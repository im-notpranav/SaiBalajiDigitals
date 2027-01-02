import type { Prisma, StockUnit } from "@prisma/client";
import { HttpError } from "../controllers/accounts.controller";
import { defaultBranchId } from "../utils/branches";
import { prisma } from "../utils/prisma";
import { round2 } from "../utils/report-range";

/**
 * The stock (owner, 2027-01-02). Nothing holds a quantity: what is in stock is always IN + RETURN +
 * ADJUST - OUT of the item's moves, so the book and the figure cannot drift apart.
 *
 * Every branch keeps its own stock: a move carries the branch whose store it is of. Someone of one
 * branch works in that one; head office picks, and has the default branch's store otherwise.
 */

type Tx = Prisma.TransactionClient;
type Db = Pick<Tx, "stockMove">;

export const UNIT_LABEL: Record<StockUnit, string> = { PIECE: "piece", METER: "metre", SFT: "sq ft" };
/** "1 piece", "12.5 metres", "40 sq ft". */
export const quantity = (n: number, unit: StockUnit) => `${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${UNIT_LABEL[unit]}${n === 1 || unit === "SFT" ? "" : "s"}`;

/** The cost of an item of stock is for the Admin: not for who keeps it, the other viewers, or an overseer. */
export const seesStockCost = (user: { role: string; view_only?: boolean }) => user.role === "ADMIN" && !user.view_only;

/** The branch whose store this person works in now. */
export async function storeOf(user: { branch_id: number | null }, asked?: number | null): Promise<number> {
  if (user.branch_id !== null) {
    if (asked && asked !== user.branch_id) throw new HttpError(403, "You keep the stock of your own branch only.");
    return user.branch_id;
  }
  if (!asked) return defaultBranchId();
  if (!(await prisma.branch.count({ where: { id: asked } }))) throw new HttpError(400, "That branch is not in the list. Reload and try again.");
  return asked;
}

/** What is in stock by item and branch. Without `items`, of every item. */
export async function stockBy(db: Db, where: Prisma.StockMoveWhereInput = {}): Promise<Map<number, Map<number, number>>> {
  const sums = await db.stockMove.groupBy({ by: ["item_id", "branch_id", "kind"], where, _sum: { total: true } });
  const out = new Map<number, Map<number, number>>();
  for (const s of sums) {
    const of = out.get(s.item_id) ?? new Map<number, number>();
    const at = s.branch_id ?? 0;
    of.set(at, round2((of.get(at) ?? 0) + (s.kind === "OUT" ? -1 : 1) * Number(s._sum.total ?? 0)));
    out.set(s.item_id, of);
  }
  return out;
}

/**
 * Holds these items until the transaction ends, so two people giving out the last piece take turns.
 * Always in the order of their ids, or two such requests could wait for each other.
 */
export async function lockItems(tx: Tx, ids: number[]) {
  const wanted = [...new Set(ids)].sort((a, b) => a - b);
  if (!wanted.length) return new Map<number, Prisma.StockItemGetPayload<object>>();
  await tx.$queryRaw`SELECT id FROM "StockItem" WHERE id = ANY(${wanted}) ORDER BY id FOR UPDATE`;
  const rows = await tx.stockItem.findMany({ where: { id: { in: wanted } } });
  if (rows.length !== wanted.length) throw new HttpError(400, "An item is no longer in the list. Reload and try again.");
  return new Map(rows.map((r) => [r.id, r]));
}
type Items = Awaited<ReturnType<typeof lockItems>>;

export interface StockLine {
  item_id: number;
  qty: number;
  size: number;
}

/** A line's total, with pieces counted whole and never by size. */
export function lineTotal(line: StockLine, items: Items): StockLine & { total: number } {
  const item = items.get(line.item_id)!;
  const size = item.unit === "PIECE" ? 1 : line.size;
  if (item.unit === "PIECE" && !Number.isInteger(line.qty)) throw new HttpError(400, `${item.name} is counted in pieces. Enter a whole number.`);
  const total = round2(line.qty * size);
  if (!(total > 0)) throw new HttpError(400, `Enter how much of ${item.name}.`);
  if (total > 999_999_999) throw new HttpError(400, `That is too much of ${item.name}. Check the quantity.`);
  return { item_id: line.item_id, qty: line.qty, size, total };
}

const sumByItem = (lines: { item_id: number; total: number }[]) => {
  const out = new Map<number, number>();
  for (const l of lines) out.set(l.item_id, round2((out.get(l.item_id) ?? 0) + l.total));
  return out;
};

interface Common {
  branch: number;
  day: Date;
  note: string | null;
  userId: number;
  taken?: { taken_by_id: number | null; taken_by_name: string | null };
}

/** Gives material to an order, and says what it left. Refused when an item is not there in that quantity. */
export async function giveOut(tx: Tx, orderId: number, given: StockLine[], c: Common) {
  const items = await lockItems(tx, given.map((l) => l.item_id));
  const lines = given.map((l) => lineTotal(l, items));
  const stock = await stockBy(tx, { item_id: { in: [...items.keys()] }, branch_id: c.branch });
  const gone = [...sumByItem(lines)].map(([id, total]) => {
    const have = stock.get(id)?.get(c.branch) ?? 0;
    const item = items.get(id)!;
    if (total > have) throw new HttpError(409, have > 0 ? `Only ${quantity(have, item.unit)} of ${item.name} ${have === 1 ? "is" : "are"} in stock.` : `${item.name} is not in stock.`);
    return { item, before: have, after: round2(have - total) };
  });
  await tx.stockMove.createMany({
    data: lines.map((l) => ({ ...l, kind: "OUT" as const, branch_id: c.branch, day: c.day, order_id: orderId, cost_rate: items.get(l.item_id)!.cost_rate, note: c.note, created_by: c.userId, ...c.taken })),
  });
  return gone;
}

/**
 * Takes unused material back from an order, never more than it still has. It comes back at the cost
 * it went out at, the last given first, so the order ends up with the cost of what it used even
 * when the item's cost has changed in between. It goes back to the store it is brought to.
 */
export async function takeBack(tx: Tx, orderId: number, brought: StockLine[], c: Common) {
  const items = await lockItems(tx, brought.map((l) => l.item_id));
  const lines = brought.map((l) => lineTotal(l, items));
  const moves = await tx.stockMove.findMany({ where: { order_id: orderId, item_id: { in: [...items.keys()] }, kind: { in: ["OUT", "RETURN"] } }, orderBy: { id: "desc" } });
  /** What is still out, by item and cost; the latest cost comes first. */
  const out = new Map<number, { cost: Prisma.Decimal | null; left: number }[]>();
  for (const m of moves) {
    const of = out.get(m.item_id) ?? [];
    let at = of.find((x) => String(x.cost) === String(m.cost_rate));
    if (!at) of.push((at = { cost: m.cost_rate, left: 0 }));
    at.left = round2(at.left + (m.kind === "OUT" ? 1 : -1) * Number(m.total));
    out.set(m.item_id, of);
  }
  const data: Prisma.StockMoveCreateManyInput[] = [];
  for (const l of lines) {
    const item = items.get(l.item_id)!;
    const of = (out.get(l.item_id) ?? []).filter((x) => x.left > 0);
    const left = round2(of.reduce((s, x) => s + x.left, 0));
    if (l.total > left) throw new HttpError(409, left > 0 ? `This order has ${quantity(left, item.unit)} of ${item.name} to bring back, not ${quantity(l.total, item.unit)}.` : `${item.name} was not given to this order, or all of it has come back.`);
    let rest = l.total;
    for (const x of of) {
      if (rest <= 0) break;
      const part = Math.min(rest, x.left);
      x.left = round2(x.left - part);
      rest = round2(rest - part);
      const whole = part === l.total;
      data.push({ item_id: l.item_id, qty: whole ? l.qty : part, size: whole ? l.size : 1, total: part, kind: "RETURN", branch_id: c.branch, day: c.day, order_id: orderId, cost_rate: x.cost, note: c.note, created_by: c.userId, ...c.taken });
    }
  }
  await tx.stockMove.createMany({ data });
}

/** Material that came in without a bill. */
export async function takeIn(tx: Tx, brought: StockLine[], c: Common) {
  const items = await lockItems(tx, brought.map((l) => l.item_id));
  for (const i of items.values()) if (!i.is_active) throw new HttpError(409, `${i.name} is no longer used. Bring it back into use first.`);
  await tx.stockMove.createMany({
    data: brought.map((l) => ({ ...lineTotal(l, items), kind: "IN" as const, branch_id: c.branch, day: c.day, cost_rate: items.get(l.item_id)!.cost_rate, note: c.note, created_by: c.userId })),
  });
}

/** Sets what is in stock to what was counted. The difference is kept as a move with its reason. */
export async function setCount(tx: Tx, itemId: number, counted: number, c: Common) {
  const items = await lockItems(tx, [itemId]);
  const item = items.get(itemId)!;
  if (item.unit === "PIECE" && !Number.isInteger(counted)) throw new HttpError(400, `${item.name} is counted in pieces. Enter a whole number.`);
  const have = (await stockBy(tx, { item_id: itemId, branch_id: c.branch })).get(itemId)?.get(c.branch) ?? 0;
  const change = round2(counted - have);
  if (!change) throw new HttpError(409, `The book already says ${quantity(have, item.unit)}. Nothing to correct.`);
  await tx.stockMove.create({ data: { item_id: itemId, kind: "ADJUST", branch_id: c.branch, day: c.day, qty: change, size: 1, total: change, cost_rate: item.cost_rate, note: c.note, created_by: c.userId } });
  return { before: have, after: counted };
}

/**
 * The stock moves of a purchase bill: none when it is for a real order, whose expense it is at once;
 * one for each line otherwise. Called with the bill's lines just written. `before` is what the
 * bill had put in stock until now, which may have gone out since: then the change is refused.
 */
export async function stockOfBill(tx: Tx, bill: { id: number; branch_id: number; bill_date: Date; to_stock: boolean }, before: { item_id: number; branch_id: number | null }[], userId: number) {
  const lines = await tx.purchaseLine.findMany({ where: { purchase_id: bill.id }, orderBy: { id: "asc" } });
  const items = await lockItems(tx, [...lines, ...before].map((l) => l.item_id));
  if (bill.to_stock && lines.length)
    await tx.stockMove.createMany({
      data: lines.map((l) => ({ item_id: l.item_id, kind: "IN" as const, branch_id: bill.branch_id, day: bill.bill_date, qty: l.qty, size: l.size, total: l.total, cost_rate: items.get(l.item_id)!.cost_rate, purchase_line_id: l.id, created_by: userId })),
    });
  await refuseBelowZero(tx, before, items);
}

/** Asked after moves were taken out of the book: what has gone out cannot be undone by correcting the bill. */
export async function refuseBelowZero(tx: Tx, touched: { item_id: number; branch_id: number | null }[], items: Items) {
  if (!touched.length) return;
  const stock = await stockBy(tx, { item_id: { in: touched.map((t) => t.item_id) } });
  for (const t of touched) {
    if ((stock.get(t.item_id)?.get(t.branch_id ?? 0) ?? 0) < 0)
      throw new HttpError(409, `${items.get(t.item_id)!.name} from this bill has already been given out, so the bill cannot be changed this way. Take the material back first, or correct the count.`);
  }
}

/** A day someone typed, not in the future. */
export function dayOf(day: string | undefined, today: string): Date {
  if (day && day > today) throw new HttpError(400, "The date cannot be in the future.");
  return new Date(`${day ?? today}T00:00:00Z`);
}

/** An order that material or a bill may be put on. General numbers count as one. */
export async function orderFor(id: number, doing: "give" | "return" | "bill") {
  const o = await prisma.order.findUnique({ where: { id }, select: { id: true, order_no: true, client_name: true, is_general: true, branch_id: true, cancelled_at: true, merged_into_no: true } });
  if (!o) throw new HttpError(404, "Order not found.");
  if (o.merged_into_no) throw new HttpError(409, `${o.order_no} was merged into ${o.merged_into_no}. Use that one.`);
  if (o.cancelled_at && doing === "give") throw new HttpError(409, `${o.order_no} is cancelled. No material goes out for it.`);
  return o;
}
