/**
 * Emails to clients about money (2026-12-30): the receipt of a payment, and the statement of the
 * bills still to be paid. Cash customers and No Bill clients get neither, as they get no invoice.
 */
import type { Prisma } from "@prisma/client";
import { EMAIL_READY } from "../../utils/config";
import { getSetting } from "../../utils/app-settings";
import { billPayable, CREDIT_FIELDS, EPSILON } from "../../utils/order-billing";
import { orderMoney } from "../../utils/order-payments";
import { prisma } from "../../utils/prisma";
import { DAY_MS, istDay } from "../day-sheet";
import { addressesIn, clientHtml, contactOf, EMAIL_RE } from "./client-mail";
import { queueEmail } from "./outbox";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const date = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export const CLIENT = { id: true, name: true, email: true, cc_emails: true, contact_person: true, credit_days: true, is_cash: true, no_bill: true } satisfies Prisma.ClientSelect;
export type MailClient = Prisma.ClientGetPayload<{ select: typeof CLIENT }>;

/** The client's own address, or "" when none is saved or it is not one. */
export const mailOf = (c: { email: string | null } | null | undefined) => {
  const to = (c?.email ?? "").trim().toLowerCase();
  return EMAIL_RE.test(to) ? to : "";
};

type OfClient = { id: number; client_id: number | null; client_name: string };
const key = (name: string) => name.trim().toLowerCase();

/** The Master Library client of each order: by its link, or by name on older orders. */
async function clientsOf(orders: OfClient[]): Promise<Map<number, MailClient>> {
  if (!orders.length) return new Map();
  const names = [...new Set(orders.map((o) => o.client_name.trim()))];
  const ids = [...new Set(orders.flatMap((o) => (o.client_id ? [o.client_id] : [])))];
  const rows = await prisma.client.findMany({ where: { OR: [{ id: { in: ids } }, { name: { in: names, mode: "insensitive" } }] }, select: CLIENT });
  const byId = new Map(rows.map((c) => [c.id, c]));
  const byName = new Map(rows.map((c) => [key(c.name), c]));
  return new Map(orders.flatMap((o) => {
    const c = (o.client_id ? byId.get(o.client_id) : undefined) ?? byName.get(key(o.client_name));
    return c ? [[o.id, c] as const] : [];
  }));
}

/* ------------------------------------------------------------------ receipts */

/** Where the receipt of a payment on each order would go. An order that gets none is left out. */
export async function receiptAddresses(orders: OfClient[]): Promise<Map<number, string>> {
  if (!EMAIL_READY) return new Map();
  const clients = await clientsOf(orders);
  return new Map([...clients].flatMap(([id, c]) => (c.is_cash || c.no_bill || !mailOf(c) ? [] : [[id, mailOf(c)] as const])));
}

/** A payment with all its receipt says. Null when there is no such payment. */
export async function receiptOf(paymentId: number) {
  const p = await prisma.orderPayment.findUnique({
    where: { id: paymentId },
    select: {
      id: true, amount: true, paid_on: true, method: true, reference: true, order_id: true,
      order: {
        select: {
          id: true, order_no: true, po_number: true, client_id: true, client_name: true, status: true,
          invoices: { select: { bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true } },
          payments: { select: { amount: true } },
        },
      },
    },
  });
  if (!p) return null;
  const { order } = p;
  const client = (await clientsOf([order])).get(order.id) ?? null;
  const company = await getSetting("quotation_text");
  const amount = Number(p.amount);
  const to = mailOf(client);
  const facts: [string, string][] = [["Amount received", money(amount)], ["Payment date", date(p.paid_on)]];
  if (p.method && p.method !== "Other") facts.push(["Paid by", p.method]);
  if (p.reference) facts.push(["Reference", p.reference]);
  facts.push(["Order", order.order_no]);
  // What is not billed yet is not owed yet, so only bills are named. A closed order's balance is written off.
  if (order.status !== "Completed") {
    const due = round2(order.invoices.reduce((s, i) => s + Math.max(0, billPayable(i) - Number(i.amount_received ?? 0)), 0));
    const { advance } = orderMoney(order.payments, order.invoices);
    if (order.invoices.length) facts.push([`Balance on this order's invoices on ${date(new Date())}`, due < EPSILON ? "Nil" : money(due)]);
    if (advance >= EPSILON) facts.push(["Held as advance on this order", money(advance)]);
  }
  return {
    payment: p,
    client,
    company,
    facts,
    to,
    cc: addressesIn(client?.cc_emails, to),
    subject: `Payment received: ${money(amount)} for order ${order.order_no}`,
    message: `Dear ${client?.contact_person?.trim() || order.client_name},\n\nThank you for your payment. We have received ${money(amount)} for order ${order.order_no}${order.po_number ? ` (your PO ${order.po_number})` : ""}.\n\nIf anything here does not match your records, please reply to this email.`,
  };
}

/** The receipt in the client's name, with whatever words the sender settled on. */
export async function queueReceipt(r: NonNullable<Awaited<ReturnType<typeof receiptOf>>>, words: { to: string; cc: string[]; subject: string; message: string }, userId: number) {
  const contact = await contactOf(userId);
  await queueEmail(prisma, {
    kind: "RECEIPT",
    to: words.to,
    cc: words.cc.filter((a) => a !== words.to),
    replyTo: contact.email ?? undefined,
    fromName: r.company.from_company,
    subject: words.subject,
    html: clientHtml({ message: words.message, contact, facts: r.facts }, r.company),
    ref: { type: "payment", id: r.payment.id },
    sentBy: userId,
  });
}

/**
 * The receipt that goes by itself once Accounts has recorded a payment. Returns the address, or null
 * when none was sent. Never throws: the payment is already saved.
 */
export async function sendReceipt(paymentId: number, userId: number): Promise<string | null> {
  try {
    const r = await receiptOf(paymentId);
    if (!EMAIL_READY || !r?.to || r.client?.is_cash || r.client?.no_bill) return null;
    await queueReceipt(r, r, userId);
    return r.to;
  } catch (err) {
    console.error(`Receipt of payment #${paymentId} not queued:`, err);
    return null;
  }
}

/* ------------------------------------------------------------------ statements */

export interface StatementBill {
  invoice_no: string;
  order_no: string;
  billed_on: Date;
  due_on: Date;
  amount: number;
  received: number;
  balance: number;
  days_overdue: number;
}
export interface Statement {
  client: MailClient;
  /** Oldest first. */
  bills: StatementBill[];
  total: number;
  overdue: number;
}

/** The unpaid tax invoices of every client, or of one. Bills of orders closed short are written off. */
export async function statements(clientId?: number, now = new Date()): Promise<Statement[]> {
  const only = clientId ? await prisma.client.findUnique({ where: { id: clientId }, select: { name: true } }) : null;
  if (clientId && !only) return [];
  const rows = await prisma.invoice.findMany({
    where: {
      is_cash: false,
      order: { status: { not: "Completed" }, merged_into_id: null, ...(only ? { OR: [{ client_id: clientId }, { client_name: { equals: only.name, mode: "insensitive" } }] } : {}) },
    },
    select: {
      id: true, invoice_no: true, bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true, billing_date: true, created_at: true,
      order: { select: { id: true, order_no: true, client_id: true, client_name: true } },
    },
    orderBy: [{ billing_date: "asc" }, { id: "asc" }],
  });
  const open = rows.filter((i) => billPayable(i) - Number(i.amount_received ?? 0) >= EPSILON);
  const clients = await clientsOf(open.map((i) => i.order));
  const today = Date.parse(istDay(now));
  const out = new Map<number, Statement>();
  for (const i of open) {
    const client = clients.get(i.order.id);
    if (!client || client.is_cash || client.no_bill || (clientId && client.id !== clientId)) continue;
    const s = out.get(client.id) ?? { client, bills: [], total: 0, overdue: 0 };
    const amount = billPayable(i);
    const received = Number(i.amount_received ?? 0);
    const balance = round2(amount - received);
    const billed_on = i.billing_date ?? i.created_at;
    const due_on = new Date(billed_on.getTime() + client.credit_days * DAY_MS);
    const days_overdue = Math.max(0, Math.round((today - Date.parse(istDay(due_on))) / DAY_MS));
    s.bills.push({ invoice_no: i.invoice_no, order_no: i.order.order_no, billed_on, due_on, amount, received, balance, days_overdue });
    s.total = round2(s.total + balance);
    if (days_overdue > 0) s.overdue = round2(s.overdue + balance);
    out.set(client.id, s);
  }
  return [...out.values()].sort((a, b) => b.total - a.total);
}

/** Money the client paid on orders whose bill is not made yet. */
export async function advanceHeld(client: { id: number; name: string }): Promise<number> {
  const orders = await prisma.order.findMany({
    where: { status: { not: "Completed" }, payments: { some: {} }, OR: [{ client_id: client.id }, { client_id: null, client_name: { equals: client.name, mode: "insensitive" } }] },
    select: { payments: { select: { amount: true } }, invoices: { select: { amount_received: true } } },
  });
  return round2(orders.reduce((s, o) => s + orderMoney(o.payments, o.invoices).advance, 0));
}

/** The totals and the bills as the email shows them. */
export const statementParts = (s: Statement, advance: number) => ({
  facts: [
    ["Total outstanding", money(s.total)],
    ...(s.overdue > 0 ? [["Of this, past the due date", money(s.overdue)]] : []),
    ...(advance >= EPSILON ? [["Advance held on orders not billed yet", money(advance)]] : []),
  ] as [string, string][],
  table: {
    head: ["Invoice", "Dated", "Due", "Balance"],
    rows: s.bills.map((b) => [
      [b.invoice_no, `Order ${b.order_no}`],
      [date(b.billed_on)],
      [date(b.due_on), b.days_overdue > 0 ? `${b.days_overdue} day${b.days_overdue === 1 ? "" : "s"} overdue` : ""],
      [money(b.balance), b.received >= EPSILON ? `of ${money(b.amount)}` : ""],
    ]),
  },
});
