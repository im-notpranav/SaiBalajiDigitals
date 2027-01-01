import type { Role } from "@prisma/client";
import { prisma } from "./prisma";
import { FIELD_ROLES } from "./roles";

/**
 * Payment bill block (role review D11, 2026-12-11; per person, 2026-12-25). It holds the person
 * paid, never the order: any number of requests may be raised on one order. A paster, helper or
 * driver who was paid on two orders and brought no bill for them gets no more money, whether they
 * or a CSM ask, and nor does one with a bill more than 21 days late. A CSM is never held. The
 * admin can let a person have one more request at a time (User.payment_bill_pass, spent by the
 * next request).
 */

/** Orders, not requests: several requests on one order count once. */
export const BILL_BLOCK_ORDERS = 2;
export const BILL_BLOCK_DAYS = 21;
const DAY_MS = 86_400_000;

/** The last day a bill may come in without holding up the next payment. */
export const billDueBy = (paidAt: Date) => new Date(paidAt.getTime() + BILL_BLOCK_DAYS * DAY_MS);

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

/** Paid, details to be submitted, and no bill yet. */
const NO_BILL = { status: "PAID", bill_details_required: true, attachments: { none: { kind: "BILL", deleted_at: null } } } as const;
const FIELD = FIELD_ROLES as readonly Role[];
const inField = (u: { role: Role; extra_roles: Role[] }) => [u.role, ...u.extra_roles].some((x) => FIELD.includes(x));
/** Who got the money. Someone given only by name is nobody the app can hold. */
const paidPerson = (x: { requested_by: number; payee_id: number | null }) => x.payee_id ?? x.requested_by;

/** Money paid to these people still waiting on a bill, oldest paid first. */
async function waitingBills(userIds: number[], now: Date) {
  const rows = await prisma.paymentRequest.findMany({
    where: {
      ...NO_BILL,
      payee_name: null,
      OR: [{ payee_id: { in: userIds } }, { payee_id: null, requested_by: { in: userIds } }],
    },
    select: { id: true, requested_by: true, payee_id: true, amount: true, paid_at: true, status_changed_at: true, order: { select: { order_no: true } } },
    orderBy: { paid_at: "asc" },
  });
  return rows.map((r) => {
    const paid = r.paid_at ?? r.status_changed_at;
    return {
      person: paidPerson(r),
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
  const orders = [...new Set(waiting.map((w) => w.order_no))];
  const reason =
    old.length > 0
      ? `The bill for ${old[0]!.order_no} has been waiting ${old[0]!.days} days (more than ${BILL_BLOCK_DAYS}). Submit it first.`
      : orders.length >= BILL_BLOCK_ORDERS
        ? `Bills are not submitted yet for ${orders.length} orders: ${orders.join(", ")}. Submit one first.`
        : null;
  return { blocked: reason !== null, reason, waiting, pass };
}

/** One person's block. Only field staff are ever held. */
export async function billBlockOf(userId: number, now = new Date()): Promise<BillBlock> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, extra_roles: true, payment_bill_pass: true } });
  if (!user || !inField(user)) return { blocked: false, reason: null, waiting: [], pass: false };
  return blockFrom((await waitingBills([userId], now)).map((r) => r.bill), user.payment_bill_pass);
}

/** Every person held now, for the admin and the CSM's request form. */
export async function blockedRequesters(now = new Date()) {
  const rows = await prisma.paymentRequest.findMany({ where: { ...NO_BILL, payee_name: null }, select: { requested_by: true, payee_id: true } });
  const ids = [...new Set(rows.map(paidPerson))];
  if (ids.length === 0) return [];
  const [bills, users] = await Promise.all([
    waitingBills(ids, now),
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, role: true, extra_roles: true, payment_bill_pass: true } }),
  ]);
  return users
    .filter(inField)
    .map((u) => ({ user: { id: u.id, name: u.name, role: u.role }, ...blockFrom(bills.filter((b) => b.person === u.id).map((b) => b.bill), u.payment_bill_pass) }))
    .filter((b) => b.blocked)
    .sort((a, b) => (b.waiting[0]?.days ?? 0) - (a.waiting[0]?.days ?? 0));
}
