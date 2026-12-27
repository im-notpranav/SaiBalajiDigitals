/**
 * Rate card approval (owner, 2026-12-20):
 *  - The admin approves a client's card once: its first card, or a whole new card a CSM
 *    uploads. Everything waiting for one client is one item, approved or rejected together; the
 *    admin may leave rates out or change a rate first.
 *  - Once a client has a live card, a CSM's rate changes and new line items go live at once.
 *    The admin gets one summary a day (services/rate-card-digest.ts) and may undo any of them.
 * A CSM's live change is an ACTIVE row with no decider and no batch.
 *
 * Standard rates (owner, 2026-12-22): the admin sets one standard rate per line item, and only a
 * rate below it waits. One at or above it goes live by itself, on a first card and an uploaded
 * card too: such a row has a decided_at but no decider. A line item with no standard rate keeps
 * the 2026-12-20 rules. A line item whose rate varies by job (transportation) is never on a card.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { notifyUser } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { deciderSays } from "./approval-kinds";

type Db = Prisma.TransactionClient | typeof prisma;

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const day = (d: Date) => d.toISOString().slice(0, 10);
const IST_OFFSET_MS = 330 * 60 * 1000;
const todayDate = () =>
  new Date(`${new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10)}T00:00:00.000Z`);

/** True when the client has a card in use: at least one approved (ACTIVE) rate. */
export async function hasLiveCard(db: Db, clientId: number) {
  return (await db.rateCard.count({ where: { client_id: clientId, status: "ACTIVE" } })) > 0;
}

/** True when the admin has approved a card for this client: more than rates that passed on the standard alone. */
export async function hasApprovedCard(db: Db, clientId: number) {
  return (
    (await db.rateCard.count({
      where: { client_id: clientId, status: "ACTIVE", NOT: { decided_by: null, decided_at: { not: null } } },
    })) > 0
  );
}

export const VARIES = "This rate varies by job, so it is not kept on a rate card.";

/** What a rate that passed on the standard alone carries: decided, but by nobody. */
export const byStandard = () => ({ decided_at: new Date(), decision_note: "At or above the standard rate." });

export interface RateGate {
  /** Whether a CSM's rate goes live by itself. An uploaded card's rates are judged with upload: true. */
  goesLive: (mediaId: number, rate: number, upload?: boolean) => boolean;
  standard: (mediaId: number) => number | null;
}

/**
 * Decides which of a CSM's rates for one client need the admin. A rate already in force is no
 * lower than what was accepted before, so sending the same figure again never waits.
 */
export async function rateGate(clientId: number): Promise<RateGate> {
  const [media, live, approved] = await Promise.all([
    prisma.media.findMany({ where: { standard_rate: { not: null } }, select: { id: true, standard_rate: true } }),
    liveRates([clientId]),
    hasApprovedCard(prisma, clientId),
  ]);
  const std = new Map(media.map((m) => [m.id, Number(m.standard_rate)]));
  return {
    standard: (id) => std.get(id) ?? null,
    goesLive: (id, rate, upload = false) => {
      const standard = std.get(id);
      if (standard == null) return approved && !upload;
      const now = live.get(`${clientId}:${id}`)?.rate ?? standard;
      return rate >= Math.min(standard, now) - 0.004;
    },
  };
}

/** A line item was marked as varying by job: its rates leave every card, kept as history. */
export async function retireVaryingRates(tx: Prisma.TransactionClient, mediaIds: number[], adminId: number) {
  if (!mediaIds.length) return;
  const now = new Date();
  await tx.rateCard.updateMany({ where: { media_id: { in: mediaIds }, status: "ACTIVE" }, data: { status: "REPLACED", replaced_at: now } });
  await tx.rateCard.updateMany({
    where: { media_id: { in: mediaIds }, status: "PENDING" },
    data: { status: "REJECTED", decided_by: adminId, decided_at: now, decision_note: VARIES },
  });
}

/** The link that opens one client's waiting card for the admin. */
export const waitingLink = (clientName: string) =>
  `rates/waiting/${encodeURIComponent(clientName)}`;
export const cardLink = (clientName: string) => `rates/card/${encodeURIComponent(clientName)}`;

/**
 * Tells the admin a client's card waits, once: only when nothing was waiting for that client
 * before this change, so a CSM adding 14 rates one by one sends one notification, not 14.
 */
export async function noticeCardWaiting(
  client: { id: number; name: string },
  by: { id: number; name: string },
  wasWaiting: boolean,
  what?: string,
) {
  if (wasWaiting) return;
  const replacing = await hasLiveCard(prisma, client.id);
  await notifyApprovers({
    kinds: ["RATE_CARD"],
    parties: [by.id],
    title: replacing ? `New rate card to approve: ${client.name}` : `Rate card to approve: ${client.name}`,
    body: what ?? `${by.name} is making ${client.name}'s rate card. Approve it once, as one card.`,
    tone: "info",
    adminLink: waitingLink(client.name),
    item: `rate_card/${client.id}`,
  }).catch(() => {});
}

/** Rates waiting for a client right now. */
export const waitingCount = (db: Db, clientId: number) =>
  db.rateCard.count({ where: { client_id: clientId, status: "PENDING" } });

/** The rate in force today per line item for these clients: `${client}:${media}` -> rate. */
async function liveRates(clientIds: number[]) {
  const rows = await prisma.rateCard.findMany({
    where: { client_id: { in: clientIds }, status: "ACTIVE", effective_from: { lte: todayDate() } },
    orderBy: [{ effective_from: "desc" }, { id: "desc" }],
    select: { client_id: true, media_id: true, rate: true, batch: true, media: { select: { name: true } } },
  });
  const out = new Map<string, { rate: number; media: string; media_id: number; batch: string | null }>();
  for (const r of rows) {
    const k = `${r.client_id}:${r.media_id}`;
    if (!out.has(k))
      out.set(k, { rate: Number(r.rate), media: r.media.name, media_id: r.media_id, batch: r.batch });
  }
  return out;
}

export interface WaitingCard {
  client: {
    id: number;
    name: string;
    short_name: string | null;
    csm: { id: number; name: string } | null;
  };
  /** A whole new card replacing a live one (an upload), or the client's first card. */
  replaces_live: boolean;
  /** Approving an uploaded card retires the live rates it does not list. */
  is_upload: boolean;
  by: { id: number; name: string }[];
  since: string;
  rates: {
    id: number;
    media: string;
    rate: number;
    current: number | null;
    /** The admin's standard rate for the line item. */
    standard: number | null;
    change_pct: number | null;
    effective_from: string;
    note: string | null;
    by: string | null;
  }[];
  /** Live rates an uploaded card leaves out: they stop once it is approved. */
  dropped: { media: string; rate: number }[];
}

/** GET /api/rate-cards/waiting — everything waiting, one item per client card. */
export async function waitingCards(where: Prisma.ClientWhereInput): Promise<WaitingCard[]> {
  const rows = await prisma.rateCard.findMany({
    where: { status: "PENDING", client: where },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
    include: {
      client: {
        select: {
          id: true,
          name: true,
          short_name: true,
          csmUser: { select: { id: true, name: true } },
        },
      },
      media: { select: { name: true, standard_rate: true } },
      creator: { select: { id: true, name: true } },
    },
  });
  if (!rows.length) return [];
  const clientIds = [...new Set(rows.map((r) => r.client_id))];
  const [live, liveCount] = await Promise.all([
    liveRates(clientIds),
    prisma.rateCard.groupBy({
      by: ["client_id"],
      where: { client_id: { in: clientIds }, status: "ACTIVE" },
      _count: { _all: true },
    }),
  ]);
  const hasLive = new Set(liveCount.filter((c) => c._count._all > 0).map((c) => c.client_id));

  const cards = new Map<number, WaitingCard>();
  const pendingMedia = new Map<number, Set<number>>();
  // Rows of the same upload that went live on the standard are part of the new card, not dropped.
  const batches = new Set(rows.map((r) => r.batch).filter(Boolean));
  for (const r of rows) {
    let card = cards.get(r.client_id);
    if (!card) {
      card = {
        client: {
          id: r.client.id,
          name: r.client.name,
          short_name: r.client.short_name,
          csm: r.client.csmUser,
        },
        replaces_live: hasLive.has(r.client_id),
        is_upload: false,
        by: [],
        since: r.created_at.toISOString(),
        rates: [],
        dropped: [],
      };
      cards.set(r.client_id, card);
      pendingMedia.set(r.client_id, new Set());
    }
    if (r.batch) card.is_upload = true;
    if (r.creator && !card.by.some((b) => b.id === r.creator!.id)) card.by.push(r.creator);
    pendingMedia.get(r.client_id)!.add(r.media_id);
    const current = live.get(`${r.client_id}:${r.media_id}`)?.rate ?? null;
    const rate = Number(r.rate);
    card.rates.push({
      id: r.id,
      media: r.media.name,
      rate,
      current,
      standard: r.media.standard_rate == null ? null : Number(r.media.standard_rate),
      change_pct: current ? Math.round(((rate - current) / current) * 1000) / 10 : null,
      effective_from: day(r.effective_from),
      note: r.note,
      by: r.creator?.name ?? null,
    });
  }
  for (const card of cards.values()) {
    card.rates.sort((a, b) => a.media.localeCompare(b.media));
    if (!card.is_upload) continue;
    const listed = pendingMedia.get(card.client.id)!;
    for (const [k, v] of live) {
      if (k.startsWith(`${card.client.id}:`) && !listed.has(v.media_id) && !batches.has(v.batch))
        card.dropped.push({ media: v.media, rate: v.rate });
    }
    card.dropped.sort((a, b) => a.media.localeCompare(b.media));
  }
  return [...cards.values()].sort((a, b) => a.since.localeCompare(b.since));
}

export class CardError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/**
 * Approves one client's waiting card. `leaveOut` are rates the admin unticked (rejected);
 * `rates` changes a figure before approving. An uploaded card retires the client's live rates,
 * except those of line items the admin left out; a first card has none to retire.
 */
export async function approveClientCard(
  clientId: number,
  admin: { id: number; name: string; acting_role?: string },
  opts: { leaveOut?: number[]; rates?: { id: number; rate: number }[]; note?: string | null } = {},
) {
  const leaveOut = new Set(opts.leaveOut ?? []);
  const newRate = new Map((opts.rates ?? []).map((r) => [r.id, r.rate]));
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
    const waiting = await tx.rateCard.findMany({
      where: { client_id: clientId, status: "PENDING" },
      select: { id: true, batch: true, created_by: true, media_id: true },
    });
    if (!waiting.length) throw new CardError("Nothing is waiting for this client any more.", 409);
    const approve = waiting.filter((w) => !leaveOut.has(w.id));
    if (!approve.length) throw new CardError("Tick at least one rate, or reject the card.");
    const now = new Date();
    if (approve.some((w) => w.batch)) {
      // A whole new card: the old live rates become history, except for a line item the
      // admin left out, which keeps its live rate.
      const keep = waiting.filter((w) => leaveOut.has(w.id)).map((w) => w.media_id);
      await tx.rateCard.updateMany({
        where: {
          client_id: clientId,
          status: "ACTIVE",
          // The uploads' own rows that already went live stay.
          OR: [{ batch: null }, { batch: { notIn: waiting.map((w) => w.batch).filter((b): b is string => !!b) } }],
          ...(keep.length ? { media_id: { notIn: keep } } : {}),
        },
        data: { status: "REPLACED", replaced_at: now },
      });
    }
    for (const w of approve) {
      await tx.rateCard.update({
        where: { id: w.id },
        data: {
          status: "ACTIVE",
          decided_by: admin.id,
          decided_at: now,
          decision_note: opts.note || null,
          ...(newRate.has(w.id) ? { rate: newRate.get(w.id)! } : {}),
        },
      });
    }
    const left = waiting.filter((w) => leaveOut.has(w.id));
    if (left.length) {
      await tx.rateCard.updateMany({
        where: { id: { in: left.map((w) => w.id) } },
        data: {
          status: "REJECTED",
          decided_by: admin.id,
          decided_at: now,
          decision_note: opts.note || `Left out by ${deciderSays(admin, false)}.`,
        },
      });
    }
    return {
      approved: approve.length,
      left_out: left.length,
      changed: approve.filter((a) => newRate.has(a.id)).length,
      creators: [
        ...new Set(waiting.map((w) => w.created_by).filter((x): x is number => x != null)),
      ],
    };
  });
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { name: true },
  });
  for (const uid of result.creators) {
    if (uid === admin.id) continue;
    const extra = [
      result.left_out ? `${result.left_out} left out` : "",
      result.changed ? `${result.changed} changed by ${deciderSays(admin, false)}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    await notifyUser(
      uid,
      `Rate card approved: ${client?.name ?? "client"}`,
      `${result.approved} rate${result.approved === 1 ? "" : "s"} live${extra ? ` (${extra})` : ""}.${opts.note ? ` Note: ${opts.note}` : ""} Later rates at or above the standard go live at once.`,
      "success",
      null,
      client ? cardLink(client.name) : "rates/card",
    ).catch(() => {});
  }
  return result;
}

/** Rejects everything waiting for one client. A note is required. */
export async function rejectClientCard(clientId: number, admin: { id: number; name: string; acting_role?: string }, note: string) {
  const waiting = await prisma.rateCard.findMany({
    where: { client_id: clientId, status: "PENDING" },
    select: { created_by: true },
  });
  if (!waiting.length) throw new CardError("Nothing is waiting for this client any more.", 409);
  await prisma.rateCard.updateMany({
    where: { client_id: clientId, status: "PENDING" },
    data: { status: "REJECTED", decided_by: admin.id, decided_at: new Date(), decision_note: note },
  });
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { name: true },
  });
  for (const uid of new Set(
    waiting.map((w) => w.created_by).filter((x): x is number => x != null),
  )) {
    if (uid === admin.id) continue;
    await notifyUser(
      uid,
      `Rate card rejected: ${client?.name ?? "client"}`,
      `${deciderSays(admin)} said: ${note}`,
      "warning",
      null,
      client ? cardLink(client.name) : "rates/card",
    ).catch(() => {});
  }
  return { rejected: waiting.length };
}

export interface LiveChange {
  id: number;
  client: { id: number; name: string };
  media: string;
  rate: number;
  was: number | null;
  effective_from: string;
  by: string | null;
  at: string;
  note: string | null;
  undone: boolean;
}

const UNDONE = "Undone by the admin";

/** A CSM's rate changes that went live without approval, newest first. */
export async function liveChanges(
  since: Date,
  where: Prisma.RateCardWhereInput = {},
): Promise<LiveChange[]> {
  const rows = await prisma.rateCard.findMany({
    where: {
      created_at: { gte: since },
      batch: null,
      creator: { role: { not: "ADMIN" } },
      OR: [
        { status: "ACTIVE", decided_by: null },
        { status: "REJECTED", decision_note: { startsWith: UNDONE } },
      ],
      ...where,
    },
    orderBy: { created_at: "desc" },
    take: 500,
    include: {
      client: { select: { id: true, name: true } },
      media: { select: { name: true } },
      creator: { select: { name: true } },
    },
  });
  const out: LiveChange[] = [];
  for (const r of rows) {
    // The rate it changed: the newest approved rate of the pair from before this one.
    const before = await prisma.rateCard.findFirst({
      where: {
        client_id: r.client_id,
        media_id: r.media_id,
        id: { lt: r.id },
        status: { in: ["ACTIVE", "REPLACED"] },
      },
      orderBy: [{ effective_from: "desc" }, { id: "desc" }],
      select: { rate: true },
    });
    out.push({
      id: r.id,
      client: r.client,
      media: r.media.name,
      rate: Number(r.rate),
      was: before ? Number(before.rate) : null,
      effective_from: day(r.effective_from),
      by: r.creator?.name ?? null,
      at: r.created_at.toISOString(),
      note: r.note,
      undone: r.status === "REJECTED",
    });
  }
  return out;
}

/** Undoes one live change: the rate before it applies again. */
export async function undoLiveChange(id: number, admin: { id: number; name: string }) {
  const claimed = await prisma.rateCard.updateMany({
    where: { id, status: "ACTIVE", decided_by: null, batch: null },
    data: {
      status: "REJECTED",
      decided_by: admin.id,
      decided_at: new Date(),
      decision_note: `${UNDONE} (${admin.name}).`,
    },
  });
  if (claimed.count === 0) throw new CardError("This change can no longer be undone.", 409);
  const r = await prisma.rateCard.findUniqueOrThrow({
    where: { id },
    include: { client: { select: { name: true } }, media: { select: { name: true } } },
  });
  if (r.created_by && r.created_by !== admin.id) {
    await notifyUser(
      r.created_by,
      "Rate change undone",
      `${r.media.name} at ${r.client.name}: the admin undid ${money(Number(r.rate))}. The rate before it applies again.`,
      "warning",
      null,
      cardLink(r.client.name),
    ).catch(() => {});
  }
  return r;
}
