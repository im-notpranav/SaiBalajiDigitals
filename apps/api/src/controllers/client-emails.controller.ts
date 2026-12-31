/**
 * Sending a quotation, an invoice, a receipt or a statement to the client by email, and the Admin's log of every email
 * (2026-12-30). Whoever sends sees the address, copies and words first and may change them.
 * The email goes in the queue (services/email/outbox.ts) and they are told if it fails.
 */
import type { Request, Response } from "express";
import type { EmailStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { EMAIL_READY } from "../utils/config";
import { getSetting } from "../utils/app-settings";
import { billTotal } from "../utils/order-billing";
import { LeadRefused } from "../utils/leads";
import { TicketRefused } from "../utils/client-tickets";
import { cleanFileName } from "../utils/payment-files";
import { EmailError } from "../services/mailer";
import { queueEmail, requeueEmail } from "../services/email/outbox";
import { addressesIn, clientHtml, contactOf, EMAIL_RE } from "../services/email/client-mail";
import { advanceHeld, CLIENT, date, mailOf, money, queueReceipt, receiptOf, statementParts, statements } from "../services/email/client-money";
import { billFileBytes, fail as failWith, HttpError, idOf, read } from "./accounts.controller";
import { findVisible, noteSent, numberWithRev, quotationFile } from "./quotations.controller";

const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof LeadRefused || err instanceof TicketRefused) return res.status(err.status).json({ message: err.message });
  if (err instanceof EmailError) return res.status(503).json({ message: err.message });
  return failWith(res, err, what);
};

const address = z.string().trim().toLowerCase().max(200).regex(EMAIL_RE, "Enter a valid email address.");
const sendSchema = z.object({
  to: address,
  cc: z.array(address).max(10, "At most 10 copies.").default([]),
  subject: z.string().trim().min(1, "Enter a subject.").max(200).transform((s) => s.replace(/\s+/g, " ")),
  message: z.string().trim().min(1, "Write a message.").max(3000),
});

/** What was emailed about this before, newest first. */
const sentBefore = (type: string, id: number) =>
  prisma.emailMessage.findMany({
    where: { ref_type: type, ref_id: id },
    orderBy: { id: "desc" },
    take: 5,
    select: { id: true, to_email: true, status: true, error: true, created_at: true, sender: { select: { name: true } } },
  });

/* ------------------------------------------------------------------ quotations */

async function quotationToSend(req: Request) {
  const q = await findVisible(req, idOf(req.params.id));
  if (!q) throw new HttpError(404, "Quotation not found.");
  if (q.status === "LOST") throw new HttpError(409, "This quotation is marked lost. Reopen it before sending it.");
  if (q.status === "CONVERTED") throw new HttpError(409, "This quotation is already an order.");
  return q;
}

/** GET /api/quotations/:id/email: what the send screen starts from. */
export const quotationEmailDraft = async (req: Request, res: Response) => {
  try {
    const q = await quotationToSend(req);
    const [client, lead, company, sent] = await Promise.all([
      q.client_id ? prisma.client.findUnique({ where: { id: q.client_id }, select: { email: true, cc_emails: true } }) : null,
      q.lead_id ? prisma.lead.findUnique({ where: { id: q.lead_id }, select: { email: true } }) : null,
      getSetting("quotation_text"),
      sentBefore("quotation", q.id),
    ]);
    const to = (client?.email ?? lead?.email ?? "").trim().toLowerCase();
    const no = numberWithRev(q);
    const about = q.subject.trim();
    return res.json({
      ready: EMAIL_READY,
      to,
      cc: addressesIn(client?.cc_emails, to),
      subject: `Quotation ${no} from ${company.from_company}`,
      message: `Dear ${q.attn_name.trim() ? `${q.attn_title} ${q.attn_name.trim()}` : "Sir/Madam"},\n\nThank you for your enquiry. Please find attached our quotation ${no}${about ? ` for ${about}` : ""}.\n\nPlease reply to this email with your approval, or with any changes you need.`,
      file: `${no}.pdf`,
      sent,
    });
  } catch (err) {
    return fail(res, err, "quotationEmailDraft");
  }
};

/** POST /api/quotations/:id/email. A draft is marked Sent with it, as "Mark sent" does. */
export const emailQuotation = async (req: Request, res: Response) => {
  try {
    const input = read(sendSchema, req.body);
    const q = await quotationToSend(req);
    if (!EMAIL_READY) throw new HttpError(503, "Email is not set up on the server yet.");
    const user = req.user!;
    const owner = await prisma.user.findUnique({ where: { id: q.creator.id }, select: { is_active: true } });
    const [file, company, contact] = await Promise.all([quotationFile(q, user), getSetting("quotation_text"), contactOf(owner?.is_active ? q.creator.id : user.id)]);
    const until = new Date(q.quote_date.getTime() + company.validity_days * 86_400_000);
    await prisma.$transaction(async (tx) => {
      // Only the version that was read, so the PDF and the record are always the same.
      const { count } = await tx.quotation.updateMany({
        where: { id: q.id, updated_at: q.updated_at },
        data: q.status === "DRAFT" ? { status: "SENT", sent_at: q.sent_at ?? new Date() } : { updated_at: new Date() },
      });
      if (!count) throw new HttpError(409, "This quotation was just changed. Open it again and check it before sending.");
      if (q.status === "DRAFT") await noteSent(tx, q, user.id);
      await queueEmail(tx, {
        kind: "QUOTATION",
        to: input.to,
        cc: input.cc.filter((a) => a !== input.to),
        replyTo: contact.email ?? undefined,
        fromName: company.from_company,
        subject: input.subject,
        html: clientHtml(
          { message: input.message, contact, facts: [["Quotation", numberWithRev(q)], ["Total with GST", money(Number(q.grand_total))], ["Valid until", date(until)]] },
          company,
        ),
        // Without our short name for the client, which the downloaded file carries.
        files: [{ name: `${numberWithRev(q)}.pdf`, data: file.data }],
        ref: { type: "quotation", id: q.id },
        sentBy: user.id,
      });
    });
    return res.status(202).json({ message: `Quotation is on its way to ${input.to}.` });
  } catch (err) {
    return fail(res, err, "emailQuotation");
  }
};

/* ------------------------------------------------------------------ invoices */

async function invoiceToSend(req: Request) {
  const inv = await prisma.invoice.findUnique({
    where: { id: idOf(req.params.id) },
    select: {
      id: true, invoice_no: true, is_cash: true, bill_amount: true, tax_amount: true, billing_date: true,
      billRequest: { select: { id: true, file_name: true, file_mime: true } },
      order: { select: { order_no: true, po_number: true, client_name: true, linkedClient: { select: CLIENT } } },
    },
  });
  if (!inv) throw new HttpError(404, "Bill not found.");
  if (inv.is_cash) throw new HttpError(409, "Cash and No Bill orders have no invoice to send.");
  if (!inv.billRequest?.file_name) throw new HttpError(409, "This bill has no file attached, so there is nothing to send.");
  const client = inv.order.linkedClient ?? (await prisma.client.findUnique({ where: { name: inv.order.client_name }, select: CLIENT }));
  return { inv, request: inv.billRequest, client };
}

/** GET /api/billing/invoices/:id/email */
export const invoiceEmailDraft = async (req: Request, res: Response) => {
  try {
    const { inv, request, client } = await invoiceToSend(req);
    const [company, sent] = await Promise.all([getSetting("quotation_text"), sentBefore("invoice", inv.id)]);
    const to = (client?.email ?? "").trim().toLowerCase();
    return res.json({
      ready: EMAIL_READY,
      to,
      cc: addressesIn(client?.cc_emails, to),
      subject: `Invoice ${inv.invoice_no} from ${company.from_company}`,
      message: `Dear ${client?.contact_person?.trim() || inv.order.client_name},\n\nPlease find attached our invoice ${inv.invoice_no} for order ${inv.order.order_no}${inv.order.po_number ? ` (your PO ${inv.order.po_number})` : ""}.\n\nIf anything on it needs correcting, please reply to this email.`,
      file: request.file_name,
      sent,
    });
  } catch (err) {
    return fail(res, err, "invoiceEmailDraft");
  }
};

/** POST /api/billing/invoices/:id/email */
export const emailInvoice = async (req: Request, res: Response) => {
  try {
    const input = read(sendSchema, req.body);
    const { inv, request, client } = await invoiceToSend(req);
    if (!EMAIL_READY) throw new HttpError(503, "Email is not set up on the server yet.");
    const data = await billFileBytes(request.id);
    if (!data) throw new HttpError(409, "The bill's file could not be opened. Please try again.");
    const user = req.user!;
    const [company, contact] = await Promise.all([getSetting("quotation_text"), contactOf(user.id)]);
    const facts: [string, string][] = [["Invoice", inv.invoice_no]];
    if (inv.billing_date) facts.push(["Invoice date", date(inv.billing_date)]);
    facts.push(["Amount", money(billTotal(inv))]);
    if (inv.billing_date) facts.push(["Due date", date(new Date(inv.billing_date.getTime() + (client?.credit_days ?? 30) * 86_400_000))]);
    await queueEmail(prisma, {
      kind: "INVOICE",
      to: input.to,
      cc: input.cc.filter((a) => a !== input.to),
      replyTo: contact.email ?? undefined,
      fromName: company.from_company,
      subject: input.subject,
      html: clientHtml({ message: input.message, contact, facts }, company),
      files: [{ name: cleanFileName(request.file_name!), data }],
      ref: { type: "invoice", id: inv.id },
      sentBy: user.id,
    });
    return res.status(202).json({ message: `Invoice is on its way to ${input.to}.` });
  } catch (err) {
    return fail(res, err, "emailInvoice");
  }
};

/* ------------------------------------------------------------------ receipts */

async function receiptToSend(req: Request) {
  const r = await receiptOf(idOf(req.params.id));
  if (!r) throw new HttpError(404, "Payment not found.");
  if (Number(r.payment.amount) <= 0) throw new HttpError(409, "This line is a correction, not a payment, so it has no receipt.");
  if (r.client?.is_cash || r.client?.no_bill) throw new HttpError(409, "Cash customers and No Bill clients are not sent receipts by email.");
  return r;
}

/** GET /api/billing/payments/:id/email */
export const receiptEmailDraft = async (req: Request, res: Response) => {
  try {
    const { payment, to, cc, subject, message, facts } = await receiptToSend(req);
    return res.json({ ready: EMAIL_READY, to, cc, subject, message, file: null, facts, sent: await sentBefore("payment", payment.id) });
  } catch (err) {
    return fail(res, err, "receiptEmailDraft");
  }
};

/** POST /api/billing/payments/:id/email: again, or to another address. */
export const emailReceipt = async (req: Request, res: Response) => {
  try {
    const input = read(sendSchema, req.body);
    const r = await receiptToSend(req);
    if (!EMAIL_READY) throw new HttpError(503, "Email is not set up on the server yet.");
    await queueReceipt(r, input, req.user!.id);
    return res.status(202).json({ message: `Receipt is on its way to ${input.to}.` });
  } catch (err) {
    return fail(res, err, "emailReceipt");
  }
};

/* ------------------------------------------------------------------ statements */

/** GET /api/billing/statements: the clients with unpaid invoices, the most owed first. */
export const listStatements = async (_req: Request, res: Response) => {
  try {
    const all = await statements();
    const last = await prisma.emailMessage.groupBy({
      by: ["ref_id"],
      where: { ref_type: "statement", ref_id: { in: all.map((s) => s.client.id) }, status: { not: "FAILED" } },
      _max: { created_at: true },
    });
    const at = new Map(last.map((l) => [l.ref_id, l._max.created_at]));
    return res.json({
      clients: all.map((s) => ({ client_id: s.client.id, client_name: s.client.name, has_email: mailOf(s.client) !== "", bills: s.bills.length, total: s.total, overdue: s.overdue, last_sent_at: at.get(s.client.id) ?? null })),
    });
  } catch (err) {
    return fail(res, err, "listStatements");
  }
};

async function statementToSend(req: Request) {
  const [s] = await statements(idOf(req.params.id));
  if (!s) throw new HttpError(409, "This client has no unpaid invoice, so there is no statement to send.");
  return { s, ...statementParts(s, await advanceHeld(s.client)) };
}

/** GET /api/billing/statements/:id/email, by client */
export const statementEmailDraft = async (req: Request, res: Response) => {
  try {
    const { s, facts, table } = await statementToSend(req);
    const [company, sent] = await Promise.all([getSetting("quotation_text"), sentBefore("statement", s.client.id)]);
    const to = mailOf(s.client);
    return res.json({
      ready: EMAIL_READY,
      to,
      cc: addressesIn(s.client.cc_emails, to),
      subject: `Statement of outstanding invoices from ${company.from_company}, ${date(new Date())}`,
      message: `Dear ${s.client.contact_person?.trim() || s.client.name},\n\nPlease find below your outstanding invoices with us as on ${date(new Date())}. We request you to arrange the payment of those that are due.\n\nIf you have already paid, please reply with the payment details so that we can update our records.`,
      file: null,
      facts,
      table,
      sent,
    });
  } catch (err) {
    return fail(res, err, "statementEmailDraft");
  }
};

/** POST /api/billing/statements/:id/email. The figures are worked out again as it is sent. */
export const emailStatement = async (req: Request, res: Response) => {
  try {
    const input = read(sendSchema, req.body);
    const { s, facts, table } = await statementToSend(req);
    if (!EMAIL_READY) throw new HttpError(503, "Email is not set up on the server yet.");
    const user = req.user!;
    const [company, contact] = await Promise.all([getSetting("quotation_text"), contactOf(user.id)]);
    await queueEmail(prisma, {
      kind: "STATEMENT",
      to: input.to,
      cc: input.cc.filter((a) => a !== input.to),
      replyTo: contact.email ?? undefined,
      fromName: company.from_company,
      subject: input.subject,
      html: clientHtml({ message: input.message, contact, facts, table, after: company.bank.trim() ? `Payment can be made to:\n${company.bank.trim()}` : undefined }, company),
      ref: { type: "statement", id: s.client.id },
      sentBy: user.id,
    });
    return res.status(202).json({ message: `Statement is on its way to ${input.to}.` });
  } catch (err) {
    return fail(res, err, "emailStatement");
  }
};

/* ------------------------------------------------------------------ the Admin's log */

const STATUSES: EmailStatus[] = ["QUEUED", "SENT", "FAILED"];
const PAGE = 50;

/** GET /api/emails?status=&q=&page= */
export const listEmails = async (req: Request, res: Response) => {
  try {
    const status = STATUSES.find((s) => s === String(req.query.status ?? "").toUpperCase());
    const q = String(req.query.q ?? "").trim().slice(0, 60);
    const page = Math.max(1, Math.min(1000, Number.parseInt(String(req.query.page ?? "1"), 10) || 1));
    const has = { contains: q, mode: "insensitive" as const };
    const where: Prisma.EmailMessageWhereInput = {
      ...(status ? { status } : {}),
      ...(q ? { OR: [{ to_email: has }, { subject: has }, { sender: { name: has } }] } : {}),
    };
    const [rows, total, grouped] = await Promise.all([
      prisma.emailMessage.findMany({
        where,
        orderBy: { id: "desc" },
        skip: (page - 1) * PAGE,
        take: PAGE,
        select: {
          id: true, kind: true, to_email: true, cc: true, subject: true, status: true, attempts: true, error: true, created_at: true, sent_at: true,
          sender: { select: { name: true } }, files: { select: { name: true }, orderBy: { id: "asc" } },
        },
      }),
      prisma.emailMessage.count({ where }),
      prisma.emailMessage.groupBy({ by: ["status"], where: { created_at: { gte: new Date(Date.now() - 30 * 86_400_000) } }, _count: { _all: true } }),
    ]);
    // Asked without the bytes: a failed email can go again only while its files are kept.
    const failed = rows.filter((r) => r.status === "FAILED").map((r) => r.id);
    const gone = new Set((await prisma.emailFile.findMany({ where: { email_id: { in: failed }, data: null }, select: { email_id: true } })).map((f) => f.email_id));
    return res.json({
      ready: EMAIL_READY,
      emails: rows.map(({ files, ...r }) => ({ ...r, files: files.map((f) => f.name), can_retry: r.status === "FAILED" && !gone.has(r.id) })),
      total,
      page,
      page_size: PAGE,
      counts_30d: Object.fromEntries(STATUSES.map((s) => [s, grouped.find((g) => g.status === s)?._count._all ?? 0])),
    });
  } catch (err) {
    return fail(res, err, "listEmails");
  }
};

/** POST /api/emails/:id/retry */
export const retryEmail = async (req: Request, res: Response) => {
  try {
    if (!(await requeueEmail(idOf(req.params.id)))) throw new HttpError(409, "Only a failed email whose file is still kept can be sent again.");
    return res.json({ message: "Queued to send again." });
  } catch (err) {
    return fail(res, err, "retryEmail");
  }
};
