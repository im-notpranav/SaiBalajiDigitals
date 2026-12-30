import { csmFilter } from "./csm-cover";
import { backedBy, ownedBy } from "./client-owner";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { recomputeOrderStatus } from "./order-derive";
import { byStandard, noticeCardWaiting, rateGate, waitingCount } from "./rate-card-approval";
import { isSharedCash } from "./cash-customer";
import { clientsOpenTo } from "./client-owner";
import { lineMoney } from "./line-money";

/**
 * Rate cards: the agreed rate for one client and one line item, from a date. The order form
 * offers the rate valid on the order's date; whatever rate is typed is billed (D9). RATE_CHANGE
 * requests filed before 2026-12-11 still settle through approveRateChange / rejectRateChange.
 */

type Db = Prisma.TransactionClient | typeof prisma;

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const sNo = (n: number) => `S${String(n).padStart(2, "0")}`;

const IST_OFFSET_MS = 330 * 60 * 1000;

/** The day (in India) of a moment, or a YYYY-MM-DD as is, as the DATE column stores it. */
export const dayOf = (d: Date | string) =>
  new Date(
    `${(typeof d === "string" ? d : new Date(d.getTime() + IST_OFFSET_MS).toISOString()).slice(0, 10)}T00:00:00.000Z`,
  );

/**
 * The active rate per line item for one client on one day, keyed by the line item's name in
 * lower case. The newest entry that has started by that day wins.
 */
export async function cardRatesFor(clientName: string, on: Date | string = new Date()) {
  const rows = await prisma.rateCard.findMany({
    where: {
      status: "ACTIVE",
      effective_from: { lte: dayOf(on) },
      client: { name: { equals: clientName, mode: "insensitive" } },
    },
    include: { media: { select: { name: true } } },
    orderBy: [{ effective_from: "desc" }, { id: "desc" }],
  });
  const rates = new Map<
    string,
    { media: string; rate: number; effective_from: Date; id: number }
  >();
  for (const r of rows) {
    const key = r.media.name.toLowerCase();
    if (!rates.has(key))
      rates.set(key, {
        media: r.media.name,
        rate: Number(r.rate),
        effective_from: r.effective_from,
        id: r.id,
      });
  }
  return rates;
}

interface Actor {
  id: number;
  name: string;
  role: string;
}

/**
 * The clients whose rate card a user may see, download, upload and change: the admin every
 * active client; a CSM only the clients they own or back up (owner, 2026-12-27). A client with
 * no CSM, the Sai Balaji Digitals house companies included, stays the admin's.
 */
export function rateCardClientWhere(user: { id: number; role: string }): Prisma.ClientWhereInput {
  if (user.role === "ADMIN") return { is_active: true };
  // Their archived clients too: a new order makes them active again (owner, 2026-12-25).
  return { OR: [ownedBy(user.id), backedBy(user.id)] };
}

/**
 * True when this user may read the client's rates to price an order (2026-12-27): the admin
 * always; a CSM for a client they may open an order for now (theirs, one with no CSM, or one
 * lent to them), or while editing an order of their own for that client.
 */
export async function mayPriceFrom(user: { id: number; role: string }, clientName: string, orderId?: number) {
  if (user.role === "ADMIN") return true;
  const name = { equals: clientName, mode: "insensitive" as const };
  if (await prisma.client.count({ where: { name, ...clientsOpenTo(user.id, true) } })) return true;
  return !!orderId && (await prisma.order.count({ where: { id: orderId, created_by: csmFilter(user.id), client_name: name } })) > 0;
}

/** True when this user manages the client's rate card (see rateCardClientWhere). */
export async function managesCard(db: Db, user: { id: number; role: string }, clientId: number) {
  return (await db.client.count({ where: { id: clientId, ...rateCardClientWhere(user) } })) > 0;
}

export interface RateChangePayload {
  items: { id: number; asked: number; card: number }[];
}

/** Today in India as YYYY-MM-DD. */
const todayIST = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);

export interface FiledRates {
  /** Cards made live at once: the line item had no card for this client (D10). */
  created: { media: string; rate: number }[];
  /** Cards filed for the admin: a new rate the CSM chose to put on the card (D9). */
  proposed: { media: string; rate: number; card: number | null }[];
  /** Cards an admin changed at once by choosing "Update rate card" on the order. */
  updated: { media: string; rate: number; card: number }[];
}

/**
 * After lines are saved: the typed rate always stands on the order (role review D9/D10,
 * 2026-12-11). The rate card learns from it:
 *  - a line item the client has no card for gets one, live from the order's date, or PENDING
 *    when the rate is below the standard;
 *  - a rate other than the card changes the card only when the user chose "Update rate card"
 *    for that line item (`updateMedia`, 2026-12-14): an admin's goes live from today, a CSM's
 *    is filed PENDING for the admin. "This order only" (the default) files nothing.
 * Names not in the Master Library are skipped. Lines are never changed here.
 *
 * 2026-12-20 (owner): a client with no live card yet gets its first rates PENDING, as one new
 * card for the admin to approve once. Once the client has a live card, a CSM who manages it
 * changes it at once (no decider: it shows in the admin's daily summary, with an Undo).
 *
 * 2026-12-22 (owner): only a rate below the line item's standard rate waits (rateGate), and a line
 * item whose rate varies by job, such as transportation, never reaches the card.
 *
 * 2026-12-29 (owner): a rate equal to the standard, or for a line item with none, waits for nobody,
 * on another CSM's client or one with no CSM too.
 */
export async function fileRateCards(
  orderId: number,
  user: Actor,
  itemIds?: number[],
  updateMedia: string[] = [],
): Promise<FiledRates> {
  const none: FiledRates = { created: [], proposed: [], updated: [] };
  const wanted = new Set(updateMedia.map((m) => m.trim().toLowerCase()).filter(Boolean));
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      order_no: true,
      client_name: true,
      date: true,
      is_lump_sum: true,
      items: {
        where: itemIds ? { id: { in: itemIds } } : {},
        select: {
          id: true,
          s_no: true,
          media: true,
          rate: true,
          orderStore: { select: { s_no: true } },
        },
        orderBy: [{ order_store_id: "asc" }, { s_no: "asc" }],
      },
    },
  });
  // The shared cash client stands for many people, so a rate typed for one is no rate for the next.
  if (!order || order.is_lump_sum || order.items.length === 0 || isSharedCash(order.client_name)) return none;
  const client = await prisma.client.findFirst({
    where: { name: { equals: order.client_name, mode: "insensitive" }, is_active: true },
    select: { id: true, name: true },
  });
  if (!client) return none;
  const card = await cardRatesFor(order.client_name, order.date);

  // One rate per line item: the first line typed for it.
  const firstByMedia = new Map<string, (typeof order.items)[number]>();
  for (const i of order.items) {
    const key = i.media.trim().toLowerCase();
    if (key && Number(i.rate) > 0 && !firstByMedia.has(key)) firstByMedia.set(key, i);
  }
  if (firstByMedia.size === 0) return none;
  const media = await prisma.media.findMany({
    where: {
      is_active: true,
      rate_varies: false,
      is_transport: false,
      name: { in: [...firstByMedia.values()].map((i) => i.media.trim()), mode: "insensitive" },
    },
    select: { id: true, name: true },
  });
  const mediaOf = new Map(media.map((m) => [m.name.toLowerCase(), m]));
  const isAdmin = user.role === "ADMIN";
  // Live at once: the admin's; a CSM's when the gate lets it through.
  const gate = await rateGate(client.id);
  const wasWaiting = (await waitingCount(prisma, client.id)) > 0;
  const out: FiledRates = { created: [], proposed: [], updated: [] };

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    for (const [key, line] of firstByMedia) {
      const m = mediaOf.get(key);
      if (!m) continue;
      const rate = Number(line.rate);
      const goesLive = isAdmin || gate.goesLive(m.id, rate);
      const decided = isAdmin
        ? { decided_by: user.id, decided_at: new Date() }
        : goesLive && gate.standard(m.id) != null
          ? byStandard()
          : {};
      const where = `${order.order_no} ${line.orderStore ? `${sNo(line.orderStore.s_no)} ` : ""}line ${line.s_no}`;
      const current = card.get(key);
      if (!current) {
        // Any card at all for this pair (one starting later, say) means it is not new.
        const any = await tx.rateCard.findFirst({
          where: { client_id: client.id, media_id: m.id, status: { in: ["ACTIVE", "PENDING"] } },
        });
        if (any) continue;
        await tx.rateCard.create({
          data: {
            client_id: client.id,
            media_id: m.id,
            rate,
            effective_from: dayOf(order.date),
            status: goesLive ? "ACTIVE" : "PENDING",
            note: `First rate, from ${where}`,
            created_by: user.id,
            ...decided,
          },
        });
        if (goesLive) out.created.push({ media: m.name, rate });
        else out.proposed.push({ media: m.name, rate, card: null });
      } else if (wanted.has(key) && goesLive && Math.abs(current.rate - rate) >= 0.005) {
        await tx.rateCard.create({
          data: {
            client_id: client.id,
            media_id: m.id,
            rate,
            effective_from: dayOf(todayIST()),
            status: "ACTIVE",
            note: `Updated from ${where}; was ${money(current.rate)}`,
            created_by: user.id,
            ...decided,
          },
        });
        out.updated.push({ media: m.name, rate, card: current.rate });
      } else if (wanted.has(key) && Math.abs(current.rate - rate) >= 0.005) {
        const waiting = await tx.rateCard.findFirst({
          where: { client_id: client.id, media_id: m.id, status: "PENDING" },
        });
        if (waiting) continue;
        await tx.rateCard.create({
          data: {
            client_id: client.id,
            media_id: m.id,
            rate,
            effective_from: dayOf(todayIST()),
            status: "PENDING",
            note: `Typed on ${where}; card ${money(current.rate)}`,
            created_by: user.id,
          },
        });
        out.proposed.push({ media: m.name, rate, card: current.rate });
      }
    }
  });

  if (out.proposed.length > 0) {
    // One notice when the client's card starts waiting; later rates join it quietly.
    const list = out.proposed.map((p) => `${p.media} ${money(p.rate)}`).join(", ");
    const why = out.proposed.some((p) => p.card != null)
      ? `${user.name} billed ${order.order_no} for ${client.name} at new rates: ${list}. Approve them once, as one card.`
      : `${user.name} priced ${order.order_no} for ${client.name}, which has no rate for these yet: ${list}. Approve the card once.`;
    await noticeCardWaiting(client, user, wasWaiting, why);
  }
  return out;
}

/** Approving a RATE_CHANGE: each line still waiting takes the CSM's rate. */
export async function approveRateChange(payload: RateChangePayload, admin: Actor) {
  const ids = (payload?.items ?? []).map((i) => i.id);
  if (ids.length === 0) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
    const lines = await tx.orderItem.findMany({
      where: { id: { in: ids }, rate_requested: { not: null } },
    });
    const orders = new Set<number>();
    for (const l of lines) {
      const rate = Number(l.rate_requested);
      await tx.orderItem.update({
        where: { id: l.id },
        data: {
          rate,
          rate_requested: null,
          amount: lineMoney({ width: Number(l.width_inches), height: Number(l.height_inches), qty: Number(l.qty), rate, per_piece: l.per_piece }).amount,
        },
      });
      orders.add(l.order_id);
    }
    for (const o of orders) await recomputeOrderStatus(tx, o);
  });
}

/** Rejecting or withdrawing a RATE_CHANGE: the lines stay at the card rate. */
export async function rejectRateChange(payload: RateChangePayload) {
  const ids = (payload?.items ?? []).map((i) => i.id);
  if (ids.length === 0) return;
  await prisma.orderItem.updateMany({ where: { id: { in: ids } }, data: { rate_requested: null } });
}
