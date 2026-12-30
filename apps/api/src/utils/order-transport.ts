import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { localityOf } from "./base-city";
import { currentBranch } from "./branch-scope";
import { nameKey } from "./lookups";
import { lineMoney } from "./line-money";

/**
 * Transportation (owner, 2026-12-29). An order with a store Out of Base City carries one
 * transportation line, on the first such store: the up and down kilometres for all of them, times
 * one rate. It is billed like any line and is never printed, installed or put on a machine, and
 * its rate needs no approval. Lump-sum and general expense orders are left out. An order saved
 * before this rule is asked for it only once a store is added or moved.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export interface TransportAsk {
  km: number;
  rate: number;
}

export const TRANSPORT_NEEDED =
  "One or more stores are Out of Base City. Enter the up and down kilometres and one transportation rate for the whole order.";
export const TRANSPORT_ONCE = "An order has one transportation line. Remove the extra one.";
/** The 400 body the form reads to open its transportation line. */
export const transportNeededBody = () => ({ message: TRANSPORT_NEEDED, needs_transport: true });

/** The line item transportation is kept under. The database holds one at most; it is made when missing. */
export async function transportMedia(db: Db = prisma): Promise<{ id: number; name: string }> {
  const select = { id: true, name: true, is_active: true } as const;
  const found = await db.media.findFirst({ where: { is_transport: true }, select });
  if (found) {
    // It is needed on every such order, so it is never left archived.
    if (!found.is_active) await db.media.update({ where: { id: found.id }, data: { is_active: true } });
    return found;
  }
  const named = await db.media.findFirst({ where: { name: { equals: "Transportation", mode: "insensitive" } }, select });
  const data = { is_transport: true, rate_varies: true, per_piece: true, is_active: true };
  try {
    return named ? await db.media.update({ where: { id: named.id }, data, select }) : await db.media.create({ data: { name: "Transportation", ...data }, select });
  } catch (err: any) {
    // Someone else made it at the same moment.
    const now = err?.code === "P2002" ? await prisma.media.findFirst({ where: { is_transport: true }, select }) : null;
    if (now) return now;
    throw err;
  }
}

/** What the transportation line is called, without making it. */
export const transportName = async (db: Db = prisma) => (await db.media.findFirst({ where: { is_transport: true }, select: { name: true } }))?.name ?? "Transportation";

/** Which of these locations are Out of Base City for a branch, as a test on a location. */
export async function outOfBaseCity(db: Db, locations: string[], branch: number | null): Promise<(location: string) => boolean> {
  const names = [...new Set(locations.map((l) => l.trim()).filter(Boolean))];
  if (!names.length) return () => false;
  const areas = await db.area.findMany({
    where: { OR: names.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
    select: { name: true, base_branch_id: true },
  });
  const far = new Set(areas.filter((a) => localityOf(a, branch) === "NON_LOCAL").map((a) => nameKey(a.name)));
  return (location) => far.has(nameKey(location));
}

/** What the line stores: kilometres stand in the quantity, so amount = km x rate like any piece. */
export const transportColumns = (t: TransportAsk, media: string) => ({
  media,
  width_inches: 0,
  height_inches: 0,
  qty: t.km,
  total_sft: 0,
  rate: t.rate,
  amount: lineMoney({ width: 0, height: 0, qty: t.km, rate: t.rate, per_piece: true }).amount,
  per_piece: true,
  is_transport: true,
  transport_km: t.km,
});

interface FormLine {
  media: string;
  qty: number;
  rate: number;
  width_inches: number;
  height_inches: number;
  is_transport?: boolean;
  transport_km?: number | null;
  remarks?: string | null;
  [k: string]: unknown;
}
interface FormStore {
  store_name: string;
  location: string;
  items: any[];
}

/** Writes a submitted line as the transportation line, in place. */
export function asTransport(line: FormLine, media: string): void {
  const km = Number(line.transport_km ?? line.qty);
  Object.assign(line, transportColumns({ km, rate: Number(line.rate) }, media), { remarks: null, remarks_other_text: null, adjustment_amount: null });
}

/**
 * Checks a new order's transportation and puts its line on the first store Out of Base City, in
 * place. Returns why the order cannot be saved, or null.
 */
export async function settleTransport(db: Db, stores: FormStore[], ask?: TransportAsk | null, branch: number | null = currentBranch()): Promise<{ message: string; needs_transport?: boolean } | null> {
  const known = await db.media.findFirst({ where: { is_transport: true }, select: { name: true } });
  const isLine = (i: FormLine) => !!i.is_transport || (!!known && nameKey(i.media) === nameKey(known.name));
  const lines = stores.flatMap((s) => s.items.filter(isLine));
  if (lines.length > 1) return { message: TRANSPORT_ONCE };
  const isFar = await outOfBaseCity(db, stores.map((s) => s.location), branch);
  const first = stores.find((s) => isFar(s.location));
  let line = lines[0];
  // Asked for beside the lines: the upload's own columns, or the question the server's refusal opens.
  if (!line && ask && (first ?? stores[0])) {
    line = { ...transportColumns(ask, (await transportMedia(db)).name) };
    const at = (first ?? stores[0])!;
    at.items = [...at.items, line];
  }
  if (!line) return first ? transportNeededBody() : null;
  if (!(Number(line.transport_km ?? line.qty) > 0) || !(Number(line.rate) > 0)) return transportNeededBody();
  asTransport(line, (await transportMedia(db)).name);
  const from = stores.find((s) => s.items.includes(line))!;
  const to = first ?? from;
  from.items = from.items.filter((i) => i !== line);
  const bare = stores.find((s) => s.items.length === 0);
  if (bare) return { message: `${bare.store_name} has no line item. Transportation alone is not enough.` };
  to.items = [...to.items, line];
  return null;
}

/** An order whose transportation is missing: the caller answers with `transportNeededBody`. */
export class TransportNeeded extends Error {
  constructor() {
    super(TRANSPORT_NEEDED);
  }
}

/**
 * After a store was added, moved or removed: makes sure the order has its transportation line, on
 * the first store Out of Base City. `ask` is what the form typed. Throws TransportNeeded when it is
 * wanted and nobody typed it. An order already billed keeps its line where it is.
 */
export async function keepTransport(tx: Prisma.TransactionClient, orderId: number, ask?: TransportAsk | null): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      is_lump_sum: true,
      is_general: true,
      stores: { select: { id: true, location: true }, orderBy: { s_no: "asc" } },
      items: { select: { id: true, order_store_id: true, media: true, is_transport: true }, orderBy: { id: "asc" } },
      branch_id: true,
      _count: { select: { invoices: true } },
    },
  });
  if (order.is_lump_sum || order.is_general) return;
  const isFar = await outOfBaseCity(tx, order.stores.map((s) => s.location), order.branch_id);
  const first = order.stores.find((s) => isFar(s.location));
  if (!first) return;
  const media = await transportMedia(tx);
  let line = order.items.find((i) => i.is_transport);
  // An order from before the rule may hold the same line item, typed by hand: that is its line.
  const typed = line ? undefined : order.items.find((i) => nameKey(i.media) === nameKey(media.name));
  if (typed) line = await tx.orderItem.update({ where: { id: typed.id }, data: { is_transport: true, machine_id: null } });
  const nextSNo = async () => ((await tx.orderItem.aggregate({ where: { order_store_id: first.id }, _max: { s_no: true } }))._max.s_no ?? 0) + 1;
  if (line) {
    if (line.order_store_id !== first.id && !order._count.invoices) {
      await tx.orderItem.update({ where: { id: line.id }, data: { order_store_id: first.id, s_no: await nextSNo() } });
    }
    return;
  }
  if (!ask) throw new TransportNeeded();
  await tx.orderItem.create({ data: { order_id: orderId, order_store_id: first.id, s_no: await nextSNo(), ...transportColumns(ask, media.name) } });
  await clearTransportMachine(tx, orderId);
}

/**
 * The transportation line of a store about to be removed moves to the next store Out of Base City.
 * With none left it goes with the store.
 */
export async function moveTransportOff(tx: Prisma.TransactionClient, orderId: number, storeId: number): Promise<void> {
  const line = await tx.orderItem.findFirst({ where: { order_store_id: storeId, is_transport: true }, select: { id: true } });
  if (!line) return;
  const others = await tx.orderStore.findMany({ where: { order_id: orderId, id: { not: storeId } }, select: { id: true, location: true }, orderBy: { s_no: "asc" } });
  const { branch_id } = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { branch_id: true } });
  const isFar = await outOfBaseCity(tx, others.map((s) => s.location), branch_id);
  const next = others.find((s) => isFar(s.location));
  if (!next) return;
  const last = await tx.orderItem.aggregate({ where: { order_store_id: next.id }, _max: { s_no: true } });
  await tx.orderItem.update({ where: { id: line.id }, data: { order_store_id: next.id, s_no: (last._max.s_no ?? 0) + 1 } });
}

/** The database puts a new line on its line item's machine; transportation is on none. */
export const clearTransportMachine = (tx: Prisma.TransactionClient, orderId: number) =>
  tx.orderItem.updateMany({ where: { order_id: orderId, is_transport: true, machine_id: { not: null } }, data: { machine_id: null } });

/** Whether these stores want a transportation line. */
export const wantsTransport = async (db: Db, locations: string[], branch: number | null) => {
  const isFar = await outOfBaseCity(db, locations, branch);
  return locations.some(isFar);
};

/**
 * Two orders becoming one keep one transportation line: the kilometres and the amounts are added,
 * so the value is the same. Call before the stores move.
 */
export async function mergeTransport(tx: Prisma.TransactionClient, targetId: number, otherId: number): Promise<void> {
  const [keep, gone] = await Promise.all([targetId, otherId].map((order_id) => tx.orderItem.findFirst({ where: { order_id, is_transport: true } })));
  if (!keep || !gone) return;
  const km = Number(keep.qty) + Number(gone.qty);
  const amount = Number((Number(keep.amount) + Number(gone.amount)).toFixed(2));
  await tx.orderItem.delete({ where: { id: gone.id } });
  await tx.orderItem.update({ where: { id: keep.id }, data: { qty: km, transport_km: km, amount, rate: Number((amount / km).toFixed(2)) } });
  await tx.orderChangeLog.create({
    data: {
      order_id: targetId,
      order_item_id: keep.id,
      field_changed: "Transportation",
      old_value: `${Number(keep.qty)} km, ₹${Number(keep.amount).toFixed(2)}`,
      new_value: `${km} km, ₹${amount.toFixed(2)} (with the combined order's)`,
    },
  });
}
