import type { Prisma } from "@prisma/client";
import { HttpError } from "../controllers/accounts.controller";
import { acrossBranches } from "../utils/branch-scope";
import { payeeName } from "../utils/payment-payees";
import { prisma } from "../utils/prisma";
import { istDay, round2 } from "../utils/report-range";
import { costOf, particularsOf } from "./petty-cash";

/**
 * What paid a purchase bill (owner, 2027-01-02). Petty cash and payment requests are books of their
 * own, so a bill paid from one of them stands in both. The bill keeps which entry or request it
 * was, and the money counts once: on the bill, and no more where the payment stands. Nothing is
 * matched by its amount alone, because two real costs of the same amount would then count as one;
 * such a pair is only shown as one that may be counted twice.
 */

type Tx = Prisma.TransactionClient;
export type PayerKind = "petty" | "request";
const DAY = 86_400_000;
const PAID = { in: ["PAID", "CLOSED"] } satisfies Prisma.EnumPaymentRequestStatusFilter;
/** Days between a bill and the payments offered for it. */
const NEAR = 90;
/** The office's own bills have no order to tell them apart, so only nearer ones are shown as the same. */
const NEAR_OFFICE = 30;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const apart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

const ORDER = { select: { id: true, order_no: true, is_general: true } } as const;
const ENTRY = { id: true, user_id: true, order_id: true, branch_id: true, day: true, category: true, details: true, person_name: true, order: ORDER, moves: { select: { kind: true, amount: true } } } satisfies Prisma.PettyEntrySelect;
const REQUEST = {
  id: true, order_id: true, category: true, purpose: true, amount: true, paid_amount: true, paid_at: true, status_changed_at: true,
  payee_name: true, requester: { select: { name: true } }, payee: { select: { name: true } }, order: { select: { ...ORDER.select, branch_id: true } },
} satisfies Prisma.PaymentRequestSelect;
export const PAYER_SELECT = { pettyEntry: { select: ENTRY }, paymentRequest: { select: REQUEST } } satisfies Prisma.PurchaseBillSelect;

export interface Payer {
  kind: PayerKind;
  id: number;
  who: string;
  what: string;
  on: string;
  amount: number;
  order_id: number | null;
  order_no: string | null;
}
type Found = Payer & { box: number | null; branch_id: number | null; office: boolean; purchase: boolean };
const office = (o: { is_general: boolean } | null) => !o || o.is_general;
const ofEntry = (e: Prisma.PettyEntryGetPayload<{ select: typeof ENTRY }>): Found => ({
  kind: "petty", id: e.id, who: e.person_name, what: particularsOf(e.category, e.details), on: isoDay(e.day), amount: costOf(e.moves).net,
  order_id: e.order_id, order_no: e.order?.order_no ?? null, box: e.user_id, branch_id: e.branch_id, office: office(e.order), purchase: e.category === "Purchase",
});
const ofRequest = (r: Prisma.PaymentRequestGetPayload<{ select: typeof REQUEST }>): Found => ({
  kind: "request", id: r.id, who: payeeName(r), what: r.purpose, on: istDay(r.paid_at ?? r.status_changed_at), amount: Number(r.paid_amount ?? r.amount),
  order_id: r.order_id, order_no: r.order.order_no, box: null, branch_id: r.order.branch_id, office: r.order.is_general, purchase: r.category === "MATERIAL",
});
const plain = ({ kind, id, who, what, on, amount, order_id, order_no }: Found): Payer => ({ kind, id, who, what, on, amount, order_id, order_no });

/** The entry or request a bill is linked to. */
export const payerOf = (b: Prisma.PurchaseBillGetPayload<{ select: typeof PAYER_SELECT }>): Payer | null =>
  b.pettyEntry ? plain(ofEntry(b.pettyEntry)) : b.paymentRequest ? plain(ofRequest(b.paymentRequest)) : null;

/** How much of each entry or request is the money of linked bills, in whatever branch those are. */
async function billsPaidBy(kind: PayerKind, ids: number[], except?: number, db: Pick<Tx, "purchaseBill"> = prisma): Promise<Map<number, number>> {
  const field = kind === "petty" ? "petty_entry_id" : "payment_request_id";
  if (!ids.length) return new Map();
  const rows = await acrossBranches(async () => db.purchaseBill.findMany({ where: { [field]: { in: ids }, ...(except ? { id: { not: except } } : {}) }, select: { petty_entry_id: true, payment_request_id: true, amount: true } }));
  const out = new Map<number, number>();
  for (const b of rows) out.set(b[field]!, round2((out.get(b[field]!) ?? 0) + Number(b.amount)));
  return out;
}

/**
 * What a payment costs where it stands: itself less the bills it paid, which count on their own
 * order or in stock. Bills that came to more than it leave nothing here, and count in full there.
 */
export async function lessBills(kind: PayerKind, ids: number[]): Promise<(id: number, amount: number) => number> {
  const bills = await billsPaidBy(kind, ids);
  return (id, amount) => (bills.has(id) ? Math.max(0, round2(amount - bills.get(id)!)) : amount);
}

/**
 * The payments that may have paid a bill: this order's first, then the same amount, the box of whoever
 * paid, the same branch and the nearest day. Whoever asks sees the boxes and requests of the branches they work for, and
 * only what was spent on a purchase or is the amount of the bill itself.
 */
export async function likelyPayers(bill: { amount: number; order_id: number | null; branch_id: number | null; day: string; paid_by_id?: number; id?: number }) {
  const from = new Date(Date.parse(bill.day) - NEAR * DAY), to = new Date(Date.parse(bill.day) + (NEAR + 1) * DAY);
  const [entries, requests] = await Promise.all([
    prisma.pettyEntry.findMany({ where: { day: { gte: from, lte: to } }, select: ENTRY }),
    prisma.paymentRequest.findMany({ where: { status: PAID, paid_at: { gte: from, lte: to }, OR: [{ category: "MATERIAL" }, { paid_amount: bill.amount }, { paid_amount: null, amount: bill.amount }] }, select: REQUEST }),
  ]);
  const found = [...entries.map(ofEntry), ...requests.map(ofRequest)].filter((p) => p.amount > 0 && (p.purchase || p.amount === bill.amount));
  const [petty, request] = await Promise.all((["petty", "request"] as const).map((kind) => billsPaidBy(kind, found.filter((p) => p.kind === kind).map((p) => p.id), bill.id)));
  const rank = (p: Found) => (bill.order_id !== null && p.order_id === bill.order_id ? 0 : 6) + (p.amount === bill.amount ? 0 : 3) + (p.box !== null && p.box === bill.paid_by_id ? 0 : p.branch_id === bill.branch_id ? 1 : 2);
  return found
    .map((p) => ({ p, left: round2(p.amount - ((p.kind === "petty" ? petty! : request!).get(p.id) ?? 0)) }))
    .filter((x) => x.left > 0)
    .sort((a, b) => rank(a.p) - rank(b.p) || apart(a.p.on, bill.day) - apart(b.p.on, bill.day))
    .slice(0, 60)
    .map(({ p, left }) => ({ ...plain(p), left }));
}

export const PETTY_MODE = "Petty Cash";
export const REQUEST_MODE = "Payment Request";

/**
 * The link a payment is saved with. Paid from petty cash or through a request, it must say which
 * one; paid another way it may. The payment is held, so two bills cannot both take the last of it.
 */
export async function linkTo(tx: Tx, p: { paid_mode: string; petty_entry_id?: number | null; payment_request_id?: number | null }, billId?: number) {
  const entry = p.petty_entry_id ?? null, request = p.payment_request_id ?? null;
  if (p.paid_mode === PETTY_MODE && (!entry || request)) throw new HttpError(400, "Pick the petty cash entry that paid this bill. If it is not there, it has to be written in Petty Cash first.");
  if (p.paid_mode === REQUEST_MODE && (!request || entry)) throw new HttpError(400, "Pick the payment request that paid this bill. Only requests already paid are in the list.");
  if (entry && request) throw new HttpError(400, "Pick one payment for the bill, not two.");
  if (entry) {
    await tx.$queryRaw`SELECT id FROM "PettyEntry" WHERE id = ${entry} FOR UPDATE`;
    const e = await tx.pettyEntry.findUnique({ where: { id: entry }, select: ENTRY });
    if (!e) throw new HttpError(404, "That petty cash entry is no longer there. Pick again.");
    await checkLeft(tx, ofEntry(e), billId);
  }
  if (request) {
    await tx.$queryRaw`SELECT id FROM "PaymentRequest" WHERE id = ${request} FOR UPDATE`;
    const r = await tx.paymentRequest.findFirst({ where: { id: request, status: PAID }, select: REQUEST });
    if (!r) throw new HttpError(404, "That payment request is not there, or is not paid yet. Pick again.");
    await checkLeft(tx, ofRequest(r), billId);
  }
  return { petty_entry_id: entry, payment_request_id: request };
}
async function checkLeft(tx: Tx, p: Found, billId?: number) {
  const used = (await billsPaidBy(p.kind, [p.id], billId, tx)).get(p.id) ?? 0;
  if (round2(p.amount - used) <= 0) throw new HttpError(409, used ? "All of that payment already paid other bills. Pick another one." : "Nothing was spent in that payment. Pick another one.");
}

/**
 * Bills with no link beside a payment of the same amount for a purchase on the same order: one of
 * the two may be the other. Only a question: both count until someone links them.
 */
export async function maybeTwice(bills: { id: number; amount: number; order_id: number | null; office: boolean; branch_id: number | null; day: string; linked: boolean }[]): Promise<Map<number, Payer>> {
  const open = bills.filter((b) => !b.linked);
  const out = new Map<number, Payer>();
  if (!open.length) return out;
  const orders = [...new Set(open.flatMap((b) => (b.office || b.order_id === null ? [] : [b.order_id])))];
  const days = open.filter((b) => b.office).map((b) => Date.parse(b.day));
  const near = days.length ? { gte: new Date(Math.min(...days) - NEAR_OFFICE * DAY), lte: new Date(Math.max(...days) + (NEAR_OFFICE + 1) * DAY) } : null;
  const found = await acrossBranches(async () => {
    const [entries, requests] = await Promise.all([
      prisma.pettyEntry.findMany({ where: { category: "Purchase", bills: { none: {} }, OR: [{ order_id: { in: orders } }, ...(near ? [{ day: near, OR: [{ order_id: null }, { order: { is: { is_general: true } } }] }] : [])] }, select: ENTRY }),
      prisma.paymentRequest.findMany({ where: { category: "MATERIAL", status: PAID, purchaseBills: { none: {} }, OR: [{ order_id: { in: orders } }, ...(near ? [{ paid_at: near, order: { is_general: true } }] : [])] }, select: REQUEST }),
    ]);
    return [...entries.map(ofEntry), ...requests.map(ofRequest)];
  });
  for (const b of open) {
    const same = found
      .filter((p) => p.amount === b.amount && (b.office ? p.office && (p.branch_id === null || p.branch_id === b.branch_id) && apart(p.on, b.day) <= NEAR_OFFICE : p.order_id === b.order_id))
      .sort((x, y) => apart(x.on, b.day) - apart(y.on, b.day))[0];
    if (same) out.set(b.id, plain(same));
  }
  return out;
}
