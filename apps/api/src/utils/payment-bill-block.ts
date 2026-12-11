import { prisma } from "./prisma";

/**
 * Payment bill block (role review D11, 2026-12-11). A request raised "with bill details" is
 * paid first and closed once its bill is uploaded. A requester may not raise another while
 * three of their paid requests still wait on bills, or while any one has waited more than
 * 21 days since it was paid. The admin can let them raise one more at a time
 * (User.payment_bill_pass, spent by the next request).
 */

export const BILL_BLOCK_COUNT = 3;
export const BILL_BLOCK_DAYS = 21;
const DAY_MS = 86_400_000;

export interface WaitingBill {
  id: number;
  order_no: string;
  amount: number;
  paid_at: string | null;
  days: number;
}

export interface BillBlock {
  blocked: boolean;
  /** Why, in a sentence for the requester; null when not blocked. */
  reason: string | null;
  waiting: WaitingBill[];
  /** The admin allowed one more request. */
  pass: boolean;
}

/** Paid requests of one or more requesters still waiting on a bill, oldest paid first. */
async function waitingBills(userIds: number[], now: Date) {
  const rows = await prisma.paymentRequest.findMany({
    where: {
      requested_by: { in: userIds },
      status: "PAID",
      bill_details_required: true,
      attachments: { none: { kind: "BILL", deleted_at: null } },
    },
    select: { id: true, requested_by: true, amount: true, paid_at: true, status_changed_at: true, order: { select: { order_no: true } } },
    orderBy: { paid_at: "asc" },
  });
  return rows.map((r) => {
    const paid = r.paid_at ?? r.status_changed_at;
    return {
      requested_by: r.requested_by,
      bill: {
        id: r.id,
        order_no: r.order.order_no,
        amount: Number(r.amount),
        paid_at: paid?.toISOString() ?? null,
        days: paid ? Math.floor((now.getTime() - paid.getTime()) / DAY_MS) : 0,
      } satisfies WaitingBill,
    };
  });
}

export function blockFrom(waiting: WaitingBill[], pass: boolean): BillBlock {
  const old = waiting.filter((w) => w.days > BILL_BLOCK_DAYS);
  const reason =
    old.length > 0
      ? `A paid request has waited ${old[0]!.days} days for its bill (more than ${BILL_BLOCK_DAYS}). Upload the bill first.`
      : waiting.length >= BILL_BLOCK_COUNT
        ? `${waiting.length} paid requests are waiting for bills. Upload them before raising another.`
        : null;
  return { blocked: reason !== null, reason, waiting, pass };
}

/** One requester's block. */
export async function billBlockOf(userId: number, now = new Date()): Promise<BillBlock> {
  const [rows, user] = await Promise.all([
    waitingBills([userId], now),
    prisma.user.findUnique({ where: { id: userId }, select: { payment_bill_pass: true } }),
  ]);
  return blockFrom(
    rows.map((r) => r.bill),
    !!user?.payment_bill_pass,
  );
}

/** Every requester blocked now, for the admin. */
export async function blockedRequesters(now = new Date()) {
  const rows = await prisma.paymentRequest.findMany({
    where: { status: "PAID", bill_details_required: true, attachments: { none: { kind: "BILL", deleted_at: null } } },
    select: { requested_by: true },
    distinct: ["requested_by"],
  });
  const ids = rows.map((r) => r.requested_by);
  if (ids.length === 0) return [];
  const [bills, users] = await Promise.all([
    waitingBills(ids, now),
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, role: true, payment_bill_pass: true } }),
  ]);
  return users
    .map((u) => ({ user: { id: u.id, name: u.name, role: u.role }, ...blockFrom(bills.filter((b) => b.requested_by === u.id).map((b) => b.bill), u.payment_bill_pass) }))
    .filter((b) => b.blocked)
    .sort((a, b) => (b.waiting[0]?.days ?? 0) - (a.waiting[0]?.days ?? 0));
}
