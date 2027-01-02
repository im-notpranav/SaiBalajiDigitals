import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { recomputeOrderStatus } from "../utils/order-derive";
import { NOT_CANCELLED } from "../utils/order-status";
import { lockFinance } from "../utils/finance-guard";
import { lineMoney } from "../utils/line-money";
import { cardRatesFor } from "../utils/rate-card";
import { atLeast } from "../utils/rate-card-compare";
import { deciderSays } from "../utils/approval-kinds";
import { notifyApprovers } from "./approval-alerts";
import { recordReturn, tellSentBack } from "./approval-returns";
import { notifyUser } from "./notifications.service";

/**
 * Rates below the standard, waiting on an order (owner, 2026-12-28). One order is one decision:
 * each line keeps its typed rate or takes the one the approver sets. utils/low-rate.ts says which
 * lines wait.
 */

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
type Actor = { id: number; name: string; role: string; acting_role?: string };

export interface WaitingLowRate {
  order: { id: number; order_no: string; client_name: string };
  by: { id: number; name: string }[];
  since: Date;
  /** What the CSM wrote. */
  reason: string | null;
  lines: {
    id: number;
    store: string;
    s_no: number;
    media: string;
    width: number;
    height: number;
    qty: number;
    total_sft: number;
    per_piece: boolean;
    /** The rate typed, and what the line comes to at it. */
    rate: number;
    amount: number;
    standard: number;
    /** The client's approved rate, when there is one. */
    card: number | null;
  }[];
}

/** Every order with a low rate waiting, the oldest first. */
export async function waitingLowRates(where: Prisma.OrderItemWhereInput = {}): Promise<WaitingLowRate[]> {
  const items = await prisma.orderItem.findMany({
    where: { AND: [where, { low_rate_state: "PENDING", order: NOT_CANCELLED }] },
    include: { order: { select: { id: true, order_no: true, client_name: true, date: true } }, orderStore: { select: { s_no: true, store_name: true } } },
    orderBy: [{ low_rate_at: "asc" }, { order_store_id: "asc" }, { s_no: "asc" }],
    take: 2000,
  });
  const askers = [...new Set(items.flatMap((i) => (i.low_rate_by ? [i.low_rate_by] : [])))];
  const people = new Map((await prisma.user.findMany({ where: { id: { in: askers } }, select: { id: true, name: true } })).map((u) => [u.id, u]));
  const orders = new Map<number, WaitingLowRate>();
  const cards = new Map<number, Awaited<ReturnType<typeof cardRatesFor>>>();
  for (const i of items) {
    let o = orders.get(i.order_id);
    if (!o) {
      const { date, ...order } = i.order;
      cards.set(i.order_id, await cardRatesFor(order.client_name, date));
      o = { order, by: [], since: i.low_rate_at ?? date, reason: null, lines: [] };
      orders.set(i.order_id, o);
    }
    if (i.low_rate_reason && !o.reason?.includes(i.low_rate_reason)) o.reason = [o.reason, i.low_rate_reason].filter(Boolean).join(". ");
    const asker = i.low_rate_by ? people.get(i.low_rate_by) : undefined;
    if (asker && !o.by.some((b) => b.id === asker.id)) o.by.push(asker);
    o.lines.push({
      id: i.id,
      store: `S${String(i.orderStore.s_no).padStart(2, "0")} ${i.orderStore.store_name}`,
      s_no: i.s_no,
      media: i.media,
      width: Number(i.width_inches),
      height: Number(i.height_inches),
      qty: Number(i.qty),
      total_sft: Number(i.total_sft),
      per_piece: i.per_piece,
      rate: Number(i.rate),
      amount: Number(i.amount),
      standard: Number(i.low_rate_standard),
      card: cards.get(i.order_id)!.get(i.media.toLowerCase())?.rate ?? null,
    });
  }
  return [...orders.values()];
}

/** The latest lines decided, with who decided them (owner, 2027-01-02). A rate its CSM changed back is not a decision. */
export async function decidedLowRates(take = 50) {
  const items = await prisma.orderItem.findMany({
    where: { low_rate_state: { in: ["APPROVED", "CHANGED"] }, low_rate_decided_by: { not: null }, low_rate_decided_at: { not: null }, order: NOT_CANCELLED },
    select: {
      id: true, s_no: true, media: true, rate: true, low_rate_asked: true, low_rate_state: true, low_rate_by: true, low_rate_decided_by: true, low_rate_decided_at: true,
      order: { select: { id: true, order_no: true, client_name: true } }, orderStore: { select: { s_no: true, store_name: true } },
    },
    orderBy: [{ low_rate_decided_at: "desc" }, { id: "asc" }],
    take: take * 2,
  });
  const decided = items.filter((i) => i.low_rate_state === "APPROVED" || i.low_rate_by !== i.low_rate_decided_by).slice(0, take);
  const people = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(decided.map((i) => i.low_rate_decided_by!))] } }, select: { id: true, name: true } })).map((u) => [u.id, u]));
  return decided.map((i) => ({
    id: i.id, order: i.order, store: `S${String(i.orderStore.s_no).padStart(2, "0")} ${i.orderStore.store_name}`, s_no: i.s_no, media: i.media,
    asked: i.low_rate_asked == null ? null : Number(i.low_rate_asked), rate: Number(i.rate), approved: i.low_rate_state === "APPROVED",
    decided_at: i.low_rate_decided_at, decided_by: people.get(i.low_rate_decided_by!) ?? null,
  }));
}

/** Tells the approvers an order was made with rates below the standard. One notice per save. */
export async function tellLowRates(orderId: number, by: { id: number; name: string }, itemIds?: number[]): Promise<void> {
  try {
    const [o] = await waitingLowRates({ order_id: orderId, ...(itemIds ? { id: { in: itemIds } } : {}) });
    if (!o) return;
    const shown = o.lines.slice(0, 4).map((l) => `${l.media} ${inr(l.rate)}`).join(", ");
    await notifyApprovers({
      kinds: ["RATE_CARD"],
      parties: [by.id],
      title: `Rate below the allowed rate: ${o.order.order_no}`,
      body: `${by.name} made ${o.order.order_no} for ${o.order.client_name}: ${shown}${o.lines.length > 4 ? ` and ${o.lines.length - 4} more` : ""}.${o.reason ? ` Reason: ${o.reason}.` : ""} Its bill waits for you.`,
      orderId,
      adminLink: `rates/low/${orderId}`,
      item: `low_rate/${orderId}`,
    });
  } catch (err) {
    console.error("tellLowRates", err);
  }
}

/**
 * Decides an order's waiting rates. `rateOf` gives each line its rate: the typed one approves it,
 * any other changes the line and its amount. Null leaves that line waiting. Returns what was done,
 * or null when nothing was left to decide.
 *
 * With `sendBack` whoever typed a changed rate is asked to correct it. The line takes its given rate
 * meanwhile, so the bill neither waits for them nor comes out too low.
 */
export async function settleLowRates(orderId: number, admin: Actor, rateOf: (line: { id: number; media: string; rate: number; standard: number }) => number | null, note?: string | null, sendBack = false) {
  const done = await prisma.$transaction(async (tx) => {
    await lockFinance(tx, orderId);
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
    const lines = await tx.orderItem.findMany({ where: { order_id: orderId, low_rate_state: "PENDING" }, orderBy: { id: "asc" } });
    const kept: string[] = [];
    const changed: string[] = [];
    const askers = new Set<number>();
    const returned = new Map<number, number>();
    const at = new Date();
    for (const l of lines) {
      const typed = Number(l.rate);
      const rate = rateOf({ id: l.id, media: l.media, rate: typed, standard: Number(l.low_rate_standard) });
      if (rate == null) continue;
      const same = Math.abs(rate - typed) < 0.005;
      await tx.orderItem.update({
        where: { id: l.id },
        data: {
          low_rate_state: same ? "APPROVED" : "CHANGED",
          low_rate_decided_by: admin.id,
          low_rate_decided_at: at,
          ...(same
            ? {}
            : { rate, amount: lineMoney({ width: Number(l.width_inches), height: Number(l.height_inches), qty: Number(l.qty), rate, per_piece: l.per_piece }).amount }),
        },
      });
      if (l.low_rate_by) askers.add(l.low_rate_by);
      if (same) kept.push(`${l.media} ${inr(typed)}`);
      else {
        if (l.low_rate_by && !returned.has(l.low_rate_by)) returned.set(l.low_rate_by, l.id);
        changed.push(`${l.media} ${inr(typed)} to ${inr(rate)}`);
        await tx.orderChangeLog.create({
          data: { order_id: orderId, changed_by: admin.id, field_changed: `Item ${l.s_no} – Rate`, old_value: typed.toFixed(2), new_value: `${rate.toFixed(2)} (below the allowed rate)` },
        });
      }
    }
    if (!kept.length && !changed.length) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { order_no: true, created_by: true } });
    if (order.created_by) askers.add(order.created_by);
    const back: Awaited<ReturnType<typeof recordReturn>>[] = [];
    // Known by its first line, as the list of requests shows it (services/request-log).
    if (sendBack) for (const [user_id, ref_id] of returned) back.push(await recordReturn(tx, { source: "low_rate", ref_id, note: note ?? "", returned_by: admin.id, user_id }));
    await recomputeOrderStatus(tx, orderId);
    return { order, kept, changed, back, askers: [...askers].filter((id) => !back.some((b) => b.user_id === id)) };
  }, { timeout: 60_000 });
  if (!done) return null;
  const some = (list: string[]) => list.slice(0, 5).join(", ") + (list.length > 5 ? ` and ${list.length - 5} more` : "");
  for (const b of done.back) await tellSentBack(b, admin, `rate on ${done.order.order_no}`, orderId);
  for (const uid of done.askers) {
    if (uid === admin.id) continue;
    await notifyUser(
      uid,
      done.changed.length ? `Rate changed: ${done.order.order_no}` : `Rate approved: ${done.order.order_no}`,
      [
        done.changed.length ? `${deciderSays(admin)} changed ${some(done.changed)}. The amount is worked out again.` : "",
        done.kept.length ? `Approved: ${some(done.kept)}.` : "",
        note ? `Note: ${note}` : "",
      ].filter(Boolean).join(" "),
      done.changed.length ? "warning" : "success",
      orderId,
    ).catch(() => {});
  }
  return { approved: done.kept.length, changed: done.changed.length };
}

/** After a client's rate card is approved: lines at or above a rate it now holds need no approval of their own. */
export async function settleHeldByCard(clientId: number, admin: Actor): Promise<void> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { name: true } });
  if (!client) return;
  const orders = await waitingLowRates({ order: { client_name: { equals: client.name, mode: "insensitive" } } });
  for (const o of orders) {
    const allowed = new Set(o.lines.filter((l) => l.card != null && atLeast(l.rate, l.card)).map((l) => l.id));
    if (allowed.size) await settleLowRates(o.order.id, admin, (l) => (allowed.has(l.id) ? l.rate : null));
  }
}
