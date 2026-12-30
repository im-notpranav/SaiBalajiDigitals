import { acrossBranches, currentBranch } from "./branch-scope";
import { notPaid } from "./bill-unpaid";
import { prisma } from "./prisma";

/**
 * Order-number blocks, per client (Masters → client): an order still open N days after its
 * order date (default 90), or an invoice still unpaid N days after its invoice date (default
 * 120), stops a CSM from opening a new order for that client. Days of 0 switch that block off.
 * Admins are never blocked. An admin may allow one order through an approved exception, used
 * within EXCEPTION_DAYS of approval.
 */

const DAY_MS = 24 * 3600_000;
export const EXCEPTION_DAYS = 7;
/** Orders that count as done for the pending block: closed, or fully paid. */
const DONE_STATUSES = ["Completed", "PaymentReceived"] as const;

export interface BlockReason {
  kind: "PENDING_ORDER" | "UNPAID_INVOICE";
  order_id: number;
  order_no: string;
  invoice_no?: string;
  since: string;
  days: number;
  limit: number;
  /** The other branch it is of, when the reader cannot open it. */
  branch?: string;
}

export interface BlockState {
  client_name: string;
  blocked: boolean;
  reasons: BlockReason[];
  settings: { block_orders: boolean; pending_block_days: number; payment_block_days: number } | null;
  /** An approved, unused exception the user may spend on one order. */
  exception: { id: number; decided_at: string | null; expires_at: string | null } | null;
  /** The user's request waiting for the admin, if any. */
  pending_request: { id: number; created_at: string } | null;
  /** The admin released the hold for every CSM of this client: orders left and/or until when. */
  release: HoldRelease | null;
}

export interface HoldRelease {
  /** Null: no count, the date alone limits it. */
  orders_left: number | null;
  /** Null: no date, the count alone limits it. */
  until: string | null;
  note: string | null;
}

/** A way past the hold for one order: the user's own exception, or the admin's release on the client. */
export type HoldPass = { kind: "exception"; id: number } | { kind: "release"; clientId: number; ordersLeft: number | null };

const ageDays = (from: Date, now: number) => Math.floor((now - from.getTime()) / DAY_MS);

/** The admin's release, if one is set and not used up or past its date. */
export function activeRelease(
  c: { hold_release_orders: number | null; hold_release_until: Date | null; hold_release_note: string | null },
  now = Date.now(),
): HoldRelease | null {
  const { hold_release_orders: orders, hold_release_until: until } = c;
  if (orders == null && until == null) return null;
  if (orders != null && orders <= 0) return null;
  if (until != null && until.getTime() < now) return null;
  return { orders_left: orders, until: until?.toISOString() ?? null, note: c.hold_release_note };
}

type Blocks = { reasons: BlockReason[]; settings: BlockState["settings"]; release: HoldRelease | null; clientId: number | null };

/**
 * What blocks this client now, at most 20 reasons of each kind. An old order or unpaid bill in any
 * branch holds the client in all of them (owner, 2026-12-29).
 */
export const blockReasons = (clientName: string): Promise<Blocks> => {
  const reader = currentBranch();
  return acrossBranches(() => readBlocks(clientName, reader));
};

async function readBlocks(clientName: string, reader: number | null): Promise<Blocks> {
  /** Named only for an order the reader cannot open. */
  const elsewhere = (o: { branch_id: number | null; branch: { name: string } | null }) =>
    reader !== null && o.branch && o.branch_id !== reader ? { branch: o.branch.name } : {};
  const found = await prisma.client.findFirst({
    where: { name: { equals: clientName, mode: "insensitive" } },
    select: {
      id: true,
      block_orders: true,
      pending_block_days: true,
      payment_block_days: true,
      hold_release_orders: true,
      hold_release_until: true,
      hold_release_note: true,
    },
  });
  const release = found ? activeRelease(found) : null;
  const clientId = found?.id ?? null;
  const client = found
    ? { block_orders: found.block_orders, pending_block_days: found.pending_block_days, payment_block_days: found.payment_block_days }
    : null;
  if (!client || !client.block_orders) return { reasons: [], settings: client, release, clientId };
  const now = Date.now();
  const reasons: BlockReason[] = [];
  if (client.pending_block_days > 0) {
    const cutoff = new Date(now - client.pending_block_days * DAY_MS);
    const open = await prisma.order.findMany({
      where: {
        client_name: { equals: clientName, mode: "insensitive" },
        status: { notIn: [...DONE_STATUSES] },
        merged_into_id: null,
        date: { lt: cutoff },
      },
      select: { id: true, order_no: true, date: true, branch_id: true, branch: { select: { name: true } } },
      orderBy: { date: "asc" },
      take: 20,
    });
    for (const o of open)
      reasons.push({ kind: "PENDING_ORDER", order_id: o.id, order_no: o.order_no, since: o.date.toISOString(), days: ageDays(o.date, now), limit: client.pending_block_days, ...elsewhere(o) });
  }
  if (client.payment_block_days > 0) {
    const cutoff = new Date(now - client.payment_block_days * DAY_MS);
    const unpaid = await prisma.invoice.findMany({
      where: {
        billing_date: { lt: cutoff },
        ...notPaid(),
        order: { client_name: { equals: clientName, mode: "insensitive" }, status: { not: "Completed" } },
      },
      select: { invoice_no: true, billing_date: true, order: { select: { id: true, order_no: true, branch_id: true, branch: { select: { name: true } } } } },
      orderBy: { billing_date: "asc" },
      take: 20,
    });
    for (const i of unpaid)
      reasons.push({
        kind: "UNPAID_INVOICE",
        order_id: i.order.id,
        order_no: i.order.order_no,
        invoice_no: i.invoice_no,
        since: i.billing_date!.toISOString(),
        days: ageDays(i.billing_date!, now),
        limit: client.payment_block_days,
        ...elsewhere(i.order),
      });
  }
  return { reasons, settings: client, release, clientId };
}

/** An approved exception of this user for this client, not used and not expired. */
export async function usableException(userId: number, clientName: string) {
  return prisma.orderBlockException.findFirst({
    where: {
      requested_by: userId,
      client_name: { equals: clientName, mode: "insensitive" },
      status: "APPROVED",
      used_at: null,
      decided_at: { gte: new Date(Date.now() - EXCEPTION_DAYS * DAY_MS) },
    },
    orderBy: { decided_at: "asc" },
  });
}

export async function blockStateFor(user: { id: number; role: string }, clientName: string): Promise<BlockState> {
  const [{ reasons, settings, release }, exception, pending] = await Promise.all([
    blockReasons(clientName),
    usableException(user.id, clientName),
    prisma.orderBlockException.findFirst({
      where: { requested_by: user.id, client_name: { equals: clientName, mode: "insensitive" }, status: "PENDING" },
      select: { id: true, created_at: true },
    }),
  ]);
  return {
    client_name: clientName,
    blocked: user.role !== "ADMIN" && reasons.length > 0 && !release,
    reasons,
    settings,
    exception: exception
      ? {
          id: exception.id,
          decided_at: exception.decided_at?.toISOString() ?? null,
          expires_at: exception.decided_at ? new Date(exception.decided_at.getTime() + EXCEPTION_DAYS * DAY_MS).toISOString() : null,
        }
      : null,
    pending_request: pending ? { id: pending.id, created_at: pending.created_at.toISOString() } : null,
    release,
  };
}

export interface BlockedBody {
  message: string;
  blocked: true;
  client_name: string;
  reasons: BlockReason[];
}

export class OrderBlockedError extends Error {
  constructor(public readonly body: BlockedBody) {
    super(body.message);
  }
}

const describeReason = (r: BlockReason) =>
  r.kind === "PENDING_ORDER"
    ? `${r.order_no} is still open after ${r.days} days`
    : `invoice ${r.invoice_no} on ${r.order_no} is unpaid after ${r.days} days`;

/**
 * Before a non-admin opens an order: throws OrderBlockedError when the client is blocked and
 * neither the user's own exception nor the admin's release on the client lets it through.
 * Returns the pass to spend once the order exists, if one is needed. The user's exception is
 * used first, so a counted release is kept for the other CSMs.
 */
export async function assertNotBlocked(user: { id: number; role: string }, clientName: string): Promise<HoldPass | null> {
  if (user.role === "ADMIN") return null;
  const { reasons, release, clientId } = await blockReasons(clientName);
  if (reasons.length === 0) return null;
  const exception = await usableException(user.id, clientName);
  if (exception) return { kind: "exception", id: exception.id };
  if (release && clientId) return { kind: "release", clientId, ordersLeft: release.orders_left };
  throw new OrderBlockedError({
    message: `New orders for ${clientName} are on hold: ${describeReason(reasons[0]!)}${reasons.length > 1 ? ` (and ${reasons.length - 1} more)` : ""}. Ask the admin for an exception.`,
    blocked: true,
    client_name: clientName,
    reasons,
  });
}

/** Marks an exception as spent on an order. False when it was already used. */
export async function spendException(id: number, orderId: number) {
  const r = await prisma.orderBlockException.updateMany({ where: { id, used_at: null }, data: { used_at: new Date(), used_order_id: orderId } });
  return r.count === 1;
}

/** Spend a pass on the order just opened: the exception is used up, a counted release loses one. */
export async function spendHoldPass(pass: HoldPass, orderId: number) {
  if (pass.kind === "exception") return spendException(pass.id, orderId);
  if (pass.ordersLeft == null) return true; // a date-only release is not counted
  const r = await prisma.client.updateMany({
    where: { id: pass.clientId, hold_release_orders: { gt: 0 } },
    data: { hold_release_orders: { decrement: 1 } },
  });
  return r.count === 1;
}

/**
 * Every client on hold right now, by id, worked out in three queries for the Master Library's
 * "On hold" filter. Same rule as blockReasons: blocking switched on, no admin release in force,
 * and an open order or an unpaid bill older than the client's limit.
 */
export const clientsOnHold = (now = Date.now()): Promise<Set<number>> => acrossBranches(() => readHeld(now));

async function readHeld(now: number): Promise<Set<number>> {
  const [clients, open, unpaid] = await Promise.all([
    prisma.client.findMany({
      where: { block_orders: true },
      select: { id: true, name: true, pending_block_days: true, payment_block_days: true, hold_release_orders: true, hold_release_until: true, hold_release_note: true },
    }),
    prisma.order.groupBy({ by: ["client_name"], where: { status: { notIn: [...DONE_STATUSES] }, merged_into_id: null }, _min: { date: true } }),
    prisma.$queryRaw<{ k: string; d: Date }[]>`
      SELECT lower(o."client_name") AS k, min(i."billing_date") AS d
      FROM "Invoice" i JOIN "Order" o ON o."id" = i."order_id"
      WHERE i."billing_date" IS NOT NULL AND i."payment_received_at" IS NULL AND (i."credit_amount" < i."bill_amount" OR i."credit_tax" < i."tax_amount") AND o."status" <> 'Completed'
      GROUP BY 1`,
  ]);
  const oldestOpen = new Map<string, number>();
  for (const g of open) {
    const k = g.client_name.toLowerCase();
    const t = g._min.date?.getTime();
    if (t != null) oldestOpen.set(k, Math.min(t, oldestOpen.get(k) ?? Infinity));
  }
  const oldestUnpaid = new Map(unpaid.map((u) => [u.k, new Date(u.d).getTime()]));
  const held = new Set<number>();
  for (const c of clients) {
    if (activeRelease(c, now)) continue;
    const k = c.name.toLowerCase();
    const late = (since: number | undefined, days: number) => days > 0 && since != null && since < now - days * DAY_MS;
    if (late(oldestOpen.get(k), c.pending_block_days) || late(oldestUnpaid.get(k), c.payment_block_days)) held.add(c.id);
  }
  return held;
}
