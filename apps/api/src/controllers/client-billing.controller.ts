import { clientCsms, csmIn } from "../utils/client-owner";
import type { Request, Response } from "express";
import { z } from "zod";
import { statementExcel, statementName, statementOf, statementPdf } from "../services/client-statement";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { billAskBlocker } from "../utils/bill-followup";
import { shortNames } from "../utils/client-short-names";
import { billPayable, CREDIT_FIELDS, EPSILON } from "../utils/order-billing";
import { OPEN_STATUSES } from "../utils/order-status";
import { prisma } from "../utils/prisma";
import { creditDaysOf } from "../utils/cash-bill";
import { calendarDays, istDay, round2, todayIst } from "../utils/report-range";
import { addDays } from "../utils/work-allocation";

/**
 * The money side of the client portal (owner, 2026-12-25): the orders with work waiting for its
 * bill, the client's ask for that bill, and the client's own bills with what is paid and due. The
 * client sees no line rate and no order value, only what is on their bills.
 */

/** A client may remind the CSM about the same bill once a day. */
const ASK_GAP_MS = 24 * 60 * 60 * 1000;

const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
const serverError = (res: Response, where: string, err: unknown) => {
  console.error(`[client-billing] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};

/** The client this login belongs to, or null (then the login sees nothing). */
export async function clientOf(req: Request) {
  const u = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { client: { select: { id: true, name: true, is_cash: true, no_bill: true } } },
  });
  return u?.client ?? null;
}

/** ready: the client may ask. asked: the CSM has been told. preparing: Accounts is making the bill. */
export type ClientBillState = "ready" | "asked" | "preparing";

/** When the client asked for the bill now due; an ask from before the last bill is spent. */
export const liveClientAsk = (o: { client_bill_asked_at: Date | null; invoices: { created_at: Date }[] }): Date | null =>
  o.client_bill_asked_at && !o.invoices.some((i) => i.created_at > o.client_bill_asked_at!) ? o.client_bill_asked_at : null;

const BILL_INCLUDE = {
  items: true,
  adjustments: { where: { status: "Approved" as const } },
  invoices: true,
  stores: { select: { id: true, installed_at: true } },
  billRequests: { where: { status: { in: ["REQUESTED" as const, "SUBMITTED" as const, "RETURNED" as const] } }, select: { id: true } },
};

/** This client's open orders with installed work that is not billed yet. */
export async function ordersInBilling(client: { id: number; is_cash: boolean; no_bill: boolean }, orderId?: number) {
  const orders = await prisma.order.findMany({
    where: {
      client_id: client.id,
      merged_into_id: null,
      status: { in: OPEN_STATUSES },
      ...(orderId ? { id: orderId } : {}),
      OR: [{ stores: { some: { installed_at: { not: null } } } }, { items: { some: { installed_at: { not: null } } } }],
    },
    include: BILL_INCLUDE,
    orderBy: [{ date: "desc" }, { id: "desc" }],
  });
  return orders
    .filter((o) => billAskBlocker(o, client.is_cash || client.no_bill) === null)
    .map((o) => {
      const asked = liveClientAsk(o);
      const installed = new Set(o.stores.filter((s) => s.installed_at).map((s) => s.id));
      const state: ClientBillState = o.billRequests.length ? "preparing" : asked ? "asked" : "ready";
      return {
        id: o.id,
        order_no: o.order_no,
        date: o.date,
        po_number: o.po_number,
        store_count: o.stores.length,
        line_count: o.items.length,
        lines_installed: o.items.filter((i) => i.installed_at || installed.has(i.order_store_id)).length,
        state,
        asked_at: asked,
        can_ask: state === "ready" || (state === "asked" && Date.now() - asked!.getTime() >= ASK_GAP_MS),
      };
    });
}

/** Every bill raised for this client, newest first. A bill written off with its order is not due. */
export async function billsOf(clientId: number, now = new Date()) {
  const today = todayIst(now);
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { credit_days: true } });
  const bills = await prisma.invoice.findMany({
    where: { order: { client_id: clientId, merged_into_id: null } },
    select: {
      id: true, invoice_no: true, is_cash: true, bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true, billing_date: true, created_at: true, payment_received_at: true,
      order: { select: { id: true, order_no: true, po_number: true, status: true } },
    },
  });
  return bills
    .map((b) => {
      const total = billPayable(b);
      const paid = round2(Number(b.amount_received ?? 0));
      const due = b.order.status === "Completed" ? 0 : round2(Math.max(0, total - paid));
      const billed = b.billing_date ?? b.created_at;
      const due_on = addDays(istDay(billed), creditDaysOf(b, client?.credit_days));
      return {
        id: b.id,
        invoice_no: b.invoice_no,
        order_id: b.order.id,
        order_no: b.order.order_no,
        po_number: b.order.po_number,
        billing_date: billed,
        due_on,
        /** Past the client's credit days, with something still to pay. */
        overdue_days: due < EPSILON ? 0 : Math.max(0, calendarDays(`${due_on}T00:00:00+05:30`, `${today}T00:00:00+05:30`)),
        amount: total,
        paid,
        due,
        paid_on: b.payment_received_at,
        state: due < EPSILON ? ("paid" as const) : paid >= EPSILON ? ("part_paid" as const) : ("due" as const),
      };
    })
    .sort((a, b) => b.billing_date.getTime() - a.billing_date.getTime() || b.id - a.id);
}

/** What the dashboard counts beside the orders: orders in billing, bills to pay and their total. */
export async function moneySummary(client: { id: number; is_cash: boolean; no_bill: boolean }) {
  const [billing, bills] = await Promise.all([ordersInBilling(client), billsOf(client.id)]);
  const due = bills.filter((b) => b.due >= EPSILON);
  return { billing: billing.length, payments: due.length, due: round2(due.reduce((s, b) => s + b.due, 0)) };
}

/** GET /api/client-portal/orders/billing */
export async function myBilling(req: Request, res: Response) {
  try {
    const client = await clientOf(req);
    return res.json({ orders: client ? await ordersInBilling(client) : [] });
  } catch (err) {
    return serverError(res, "billing", err);
  }
}

/** GET /api/client-portal/orders/payments */
export async function myPayments(req: Request, res: Response) {
  try {
    const client = await clientOf(req);
    const bills = client ? await billsOf(client.id) : [];
    const sum = (key: "amount" | "paid" | "due") => round2(bills.reduce((s, b) => s + b[key], 0));
    return res.json({ bills, totals: { amount: sum("amount"), paid: sum("paid"), due: sum("due"), pending: bills.filter((b) => b.due >= EPSILON).length } });
  } catch (err) {
    return serverError(res, "payments", err);
  }
}

/** GET /api/client-portal/orders/statement?format=pdf|xlsx: every unpaid bill, to download (owner, 2026-12-30). */
export async function myStatement(req: Request, res: Response) {
  const format = req.query.format === "xlsx" ? "xlsx" : "pdf";
  try {
    const client = await clientOf(req);
    if (!client) return fail(res, 404, "No client is linked to this login.");
    const s = await statementOf(client);
    const file = format === "pdf" ? await statementPdf(s) : await statementExcel(s);
    res.setHeader("Cache-Control", "private, no-store");
    return res.attachment(statementName(s, format)).send(file);
  } catch (err) {
    return serverError(res, "statement", err);
  }
}

const askBody = z.object({ note: z.string().trim().max(500, "Keep the note under 500 letters.").optional().nullable() });

/** The CSM who should hear the client: the order's, else the client's own, else its backup. */
export async function csmFor(order: { created_by: number | null; client_id: number | null; branch_id: number | null }) {
  const client = order.client_id
    ? await prisma.client.findUnique({ where: { id: order.client_id }, select: clientCsms })
    : null;
  const own = csmIn(client, order.branch_id);
  const ids = [order.created_by, own?.csm_user_id, own?.backup_csm_user_id].filter((x): x is number => !!x);
  const active = new Set((await prisma.user.findMany({ where: { id: { in: ids }, is_active: true, deleted_at: null }, select: { id: true } })).map((u) => u.id));
  return ids.find((id) => active.has(id)) ?? null;
}

/** POST /api/client-portal/orders/:id/request-bill {note?}: the client asks the CSM for the bill. */
export async function askForBill(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, "Invalid order.");
  const parsed = askBody.safeParse(req.body ?? {});
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid note.");
  try {
    const client = await clientOf(req);
    const order = client && (await prisma.order.findFirst({ where: { id, client_id: client.id, merged_into_id: null }, select: { id: true, order_no: true, created_by: true, client_id: true, branch_id: true, client_bill_asked_at: true } }));
    if (!client || !order) return fail(res, 404, "Order not found.");
    const [row] = await ordersInBilling(client, id);
    if (!row) return fail(res, 409, "Nothing on this order is waiting for a bill. You can ask once work is installed.");
    if (row.state === "preparing") return fail(res, 409, "The bill is already being prepared.");
    if (!row.can_ask) return fail(res, 409, "You have asked for this bill already. You can remind us after a day.");
    // Taken in one write, so two clicks ask once.
    const { count } = await prisma.order.updateMany({
      where: { id, client_bill_asked_at: order.client_bill_asked_at },
      data: { client_bill_asked_at: new Date(), client_bill_note: parsed.data.note || null },
    });
    if (!count) return fail(res, 409, "You have asked for this bill already.");
    const short = (await shortNames())(client.name);
    const title = `${short} asks for the bill of ${order.order_no}`;
    const body = `${row.lines_installed} of ${row.line_count} lines are installed. Open the order and press Request Bill.${parsed.data.note ? ` Note: ${parsed.data.note}` : ""}`;
    const csm = await csmFor(order);
    if (csm) await notifyUser(csm, title, body, "warning", order.id, `order/${order.id}`);
    else await notifyRole("ADMIN", title, `${body} The order has no active CSM.`, "warning", order.id, `order/${order.id}`);
    return res.status(201).json({ ok: true });
  } catch (err) {
    return serverError(res, "request bill", err);
  }
}
