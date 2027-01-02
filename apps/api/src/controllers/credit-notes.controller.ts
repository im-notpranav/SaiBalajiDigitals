import { isTheirs } from "../utils/csm-cover";
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import type { AuthUser } from "../middlewares/auth.middleware";
import { delegated } from "../utils/client-owner";
import { csmBillScope } from "./billing.controller";
import { shortNames } from "../utils/client-short-names";
import { applyCredits, creditLines, creditRoom, creditTax, LIVE_CREDIT } from "../utils/credit-notes";
import { checkCoverage, currentFinance, lockFinance } from "../utils/finance-guard";
import { billPayable, EPSILON } from "../utils/order-billing";
import { isNoBill } from "../utils/cash-bill";
import { notifyApprovers } from "../services/approval-alerts";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { fail, HttpError, idOf, inr, money, read, round2, setActor } from "./accounts.controller";

/**
 * Credit notes on a bill (owner, 2026-12-30). The CSM asks, the Admin approves and the Accountant
 * issues it with its number and date. REBILL takes work off the bill to be billed again; REDUCE
 * lowers the bill for good. An Admin's own is approved as it is made.
 *
 * The Accountant makes them too (owner, 2027-01-02). Theirs waits for the Admin like the CSM's, and
 * is issued as it is approved when they gave its number and date. A note is for chosen line items
 * with an amount each, or a lump sum on the bill, and can carry files.
 */

const person = { select: { id: true, name: true } } as const;
/** A file without its bytes. */
export const FILE_SELECT = { id: true, file_name: true, mime: true, size_bytes: true, created_at: true, uploaded_by: true, uploader: person } as const;
const noteInclude = {
  asker: { select: { id: true, name: true, role: true } }, decider: person, issuer: person,
  lines: { select: { id: true, order_item_id: true, media: true, amount: true, orderItem: { select: { s_no: true, orderStore: { select: { s_no: true, store_name: true } } } } }, orderBy: { id: "asc" } },
  files: { select: FILE_SELECT, orderBy: { id: "asc" } },
  invoice: {
    select: {
      id: true, invoice_no: true, billing_date: true, bill_amount: true, tax_amount: true, credit_amount: true, credit_tax: true, amount_received: true,
      order: { select: { id: true, order_no: true, client_name: true, client_id: true, created_by: true, creator_name: true, status: true } },
    },
  },
} satisfies Prisma.CreditNoteInclude;
type NoteRow = Prisma.CreditNoteGetPayload<{ include: typeof noteInclude }>;

const isLive = (status: string) => (LIVE_CREDIT as readonly string[]).includes(status);
/** Files go on while the note stands, as the paper itself is ready only once it is issued. They come off until then. */
export const takesFiles = isLive;
export const dropsFile = (status: string, file: { uploaded_by: number | null }, user: AuthUser) =>
  (status === "REQUESTED" || status === "APPROVED") && (user.role === "ADMIN" || file.uploaded_by === user.id);

function noteOut(n: NoteRow, user: AuthUser) {
  const { order, ...bill } = n.invoice;
  const acts = !user.view_only;
  return {
    id: n.id, kind: n.kind, status: n.status, amount: Number(n.amount), tax_amount: Number(n.tax_amount), total: round2(Number(n.amount) + Number(n.tax_amount)),
    reason: n.reason, created_at: n.created_at, asked_by: n.asker && { id: n.asker.id, name: n.asker.name }, decided_by: n.decider, decided_at: n.decided_at, decision_note: n.decision_note,
    note_no: n.note_no, issued_on: n.issued_on, issued_by: n.issuer, issued_at: n.issued_at,
    lines: n.lines.map((l) => ({ id: l.id, order_item_id: l.order_item_id, media: l.media, amount: Number(l.amount), s_no: l.orderItem?.s_no ?? null, store: l.orderItem?.orderStore.store_name ?? null })),
    files: n.files.map(({ uploaded_by, ...f }) => ({ ...f, can_remove: acts && dropsFile(n.status, { uploaded_by }, user) })),
    can_attach: acts && takesFiles(n.status),
    bill: { id: bill.id, invoice_no: bill.invoice_no, billing_date: bill.billing_date, total: round2(Number(bill.bill_amount) + Number(bill.tax_amount)), tax_amount: Number(bill.tax_amount), payable: billPayable(bill), received: Number(bill.amount_received ?? 0) },
    order: { id: order.id, order_no: order.order_no, client_name: order.client_name, csm_name: order.creator_name },
    can_cancel: acts && ((n.status === "REQUESTED" && n.asked_by === user.id) || (user.role === "ADMIN" && (n.status === "APPROVED" || n.status === "ISSUED"))),
    can_decide: acts && user.role === "ADMIN" && n.status === "REQUESTED" && n.asked_by !== user.id,
    can_issue: acts && user.role === "ACCOUNTS" && n.status === "APPROVED",
  };
}

export const answersFor = async (order: { created_by: number | null; client_id: number | null }, userId: number) =>
  isTheirs(order.created_by, userId) || (await delegated(prisma, order.client_id, userId, "backup_finance"));

const day = (what: string) =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Pick the ${what}.`).transform((s) => new Date(`${s}T00:00:00Z`))
    .refine((d) => !Number.isNaN(d.getTime()) && d.getTime() <= Date.now() + 5.5 * 3_600_000, `The ${what} cannot be in the future.`);
const noteNo = z.string({ required_error: "Enter the credit note number." }).trim().min(1, "Enter the credit note number.").max(50);
/** The tax on the paper, when it is not the bill's own proportion. */
const noteTax = z.coerce.number().finite().min(0, "The tax cannot be below zero.").max(99_999_999).multipleOf(0.01, "Use at most two decimals.");
const issueBody = z.object({ note_no: noteNo, issued_on: day("credit note date"), tax_amount: noteTax.optional() });

const NUMBER_TAKEN = "Another credit note already has this number.";
const numberTaken = (err: unknown) => (err as { code?: string })?.code === "P2002" || /CreditNote_note_no/.test(String(err));
const checkDate = (billed: Date | null, issued: Date) => {
  if (billed && issued.getTime() < new Date(billed.getTime() + 5.5 * 3_600_000).setUTCHours(0, 0, 0, 0)) throw new HttpError(400, "The credit note cannot be dated before its bill.");
};

const askBody = z.object({
  invoice_id: z.number().int().positive(),
  kind: z.enum(["REBILL", "REDUCE"], { errorMap: () => ({ message: "Say whether the work is billed again or the bill is lowered for good." }) }),
  /** A lump sum on the bill. Left out when it is for line items: their amounts are added up. */
  amount: money.optional(),
  lines: z.array(z.object({ order_item_id: z.number().int().positive(), amount: money })).max(500).default([]),
  reason: z.string({ required_error: "Give the reason for the credit note." }).trim().min(3, "Give the reason for the credit note.").max(500),
  /** The Accountant's own, when the paper is already written: approval then issues it. */
  note_no: noteNo.nullish(),
  issued_on: day("credit note date").nullish(),
  tax_amount: noteTax.nullish(),
});

/** What is being asked for, checked against the bill and the lines on it. The order is locked. */
async function checkAsk(tx: Prisma.TransactionClient, orderId: number, b: z.infer<typeof askBody>, user: AuthUser) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { status: true, items: true, stores: { select: { id: true, invoice_id: true } }, invoices: { include: { creditNotes: { where: { status: { in: [...LIVE_CREDIT] } }, include: { lines: true } } } } },
  });
  const bill = order.invoices.find((i) => i.id === b.invoice_id);
  if (!bill) throw new HttpError(404, "Bill not found.");
  if (bill.is_cash || isNoBill(bill)) throw new HttpError(400, "A credit note is only for a bill made by Accounts.");
  if (b.kind === "REBILL" && order.status === "Completed") throw new HttpError(400, "This order is closed, so its work cannot be billed again. Ask to reopen the order first, or lower the bill for good.");

  const { lines } = b;
  if (new Set(lines.map((l) => l.order_item_id)).size !== lines.length) throw new HttpError(400, "A line item is picked twice. Enter its amount once.");
  if (lines.length) {
    const covered = new Map(creditLines(order, bill.id).map((i) => [i.id, i]));
    for (const l of lines) {
      const item = covered.get(l.order_item_id);
      if (!item) throw new HttpError(400, `One of the line items is not on bill ${bill.invoice_no}. Refresh and pick again.`);
      if (l.amount > item.left + EPSILON)
        throw new HttpError(400, item.left < EPSILON ? `${item.media} already has credit notes for its full amount.` : `Only ${inr(item.left)} before tax is left to credit on ${item.media}.`);
    }
  }
  const amount = lines.length ? round2(lines.reduce((s, l) => s + l.amount, 0)) : b.amount;
  if (!amount) throw new HttpError(400, "Enter the amount, or pick line items with an amount each.");
  if (lines.length && b.amount !== undefined && Math.abs(b.amount - amount) > EPSILON) throw new HttpError(400, `The line items add up to ${inr(amount)}, not ${inr(b.amount)}.`);

  const room = creditRoom(bill, bill.creditNotes);
  if (amount > room.amount + EPSILON)
    throw new HttpError(400, room.amount < EPSILON ? `Bill ${bill.invoice_no} already has credit notes for its full amount.` : `Only ${inr(room.amount)} before tax is left to credit on bill ${bill.invoice_no}.`);

  const numbered = !!(b.note_no || b.issued_on);
  if (numbered) {
    if (user.role !== "ACCOUNTS") throw new HttpError(400, "Accounts enters the number and date.");
    if (!b.note_no || !b.issued_on) throw new HttpError(400, "Enter both the credit note number and its date, or leave both empty.");
    checkDate(bill.billing_date, b.issued_on);
    const taken = await tx.creditNote.count({ where: { note_no: { equals: b.note_no, mode: "insensitive" }, status: { in: [...LIVE_CREDIT] } } });
    if (taken) throw new HttpError(409, NUMBER_TAKEN);
  }
  if (numbered && b.tax_amount != null && b.tax_amount > room.tax + EPSILON) throw new HttpError(400, `Only ${inr(room.tax)} of tax is left to credit on this bill.`);
  return {
    bill, lines, amount,
    media: new Map(order.items.map((i) => [i.id, i.media])),
    tax: numbered && b.tax_amount != null ? b.tax_amount : creditTax(bill, room, amount),
    paper: numbered ? { note_no: b.note_no!, issued_on: b.issued_on! } : {},
  };
}

/** POST /api/billing/credit-notes {invoice_id, kind, amount or lines, reason, note_no?, issued_on?, tax_amount?}: amounts are before tax. */
export const askCreditNote = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const b = read(askBody, req.body);
    const found = await prisma.invoice.findUnique({ where: { id: b.invoice_id }, select: { order_id: true, order: { select: { created_by: true, client_id: true } } } });
    if (!found) throw new HttpError(404, "Bill not found.");
    if (user.role === "CSM" && !(await answersFor(found.order, user.id))) throw new HttpError(403, "Only the order's CSM can ask for a credit note on its bill.");
    const self = user.role === "ADMIN";
    const note = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, found.order_id);
      const asked = await checkAsk(tx, found.order_id, b, user);
      await setActor(tx, user.id);
      const made = await tx.creditNote.create({
        data: {
          invoice_id: asked.bill.id, kind: b.kind, amount: asked.amount, tax_amount: asked.tax, reason: b.reason, asked_by: user.id, ...asked.paper,
          lines: { create: asked.lines.map((l) => ({ order_item_id: l.order_item_id, media: asked.media.get(l.order_item_id)!, amount: l.amount })) },
          ...(self ? { status: "APPROVED" as const, decided_by: user.id, decided_at: new Date() } : {}),
        },
        include: noteInclude,
      });
      await resolveReturn(tx, req, "credit_note", made.id);
      // The papers of one sent back go along to the corrected one, so they are not attached twice.
      const old = req.body?.return_id != null ? await tx.approvalReturn.findFirst({ where: { source: "credit_note", new_ref_id: made.id }, select: { ref_id: true } }) : null;
      if (old && (await tx.creditNoteFile.updateMany({ where: { credit_note_id: old.ref_id }, data: { credit_note_id: made.id } })).count)
        return tx.creditNote.findUniqueOrThrow({ where: { id: made.id }, include: noteInclude });
      return made;
    });
    const { order } = note.invoice;
    const short = await shortNames();
    if (self) await tellAccounts(note, user).catch(() => {});
    else
      await notifyApprovers({
        kinds: ["CREDIT_NOTE"], parties: [user.id], title: `Credit note asked: ${order.order_no}`,
        body: `${user.name} asks for a credit note of ${inr(Number(note.amount))} before tax on bill ${note.invoice.invoice_no} (${short(order.client_name)}).${note.lines.length ? ` For ${forLines(note)}.` : ""} Reason: ${note.reason}`,
        orderId: order.id, adminLink: `approvals/credit_notes/${note.id}`, item: `credit_note/${note.id}`,
      }).catch(() => {});
    return res.status(201).json(noteOut(note, user));
  } catch (err) {
    if (returnFailed(res, err)) return;
    return fail(res, err, "askCreditNote");
  }
};

/** "Flex ₹200, Vinyl ₹50", for a message. */
const forLines = (n: { lines: { media: string; amount: unknown }[] }) => {
  const named = n.lines.slice(0, 5).map((l) => `${l.media} ${inr(Number(l.amount))}`).join(", ");
  return n.lines.length > 5 ? `${named} and ${n.lines.length - 5} more` : named;
};

const tellAccounts = (n: NoteRow, user: AuthUser) =>
  notifyRole(
    "ACCOUNTS", `Credit note to issue: ${n.invoice.order.order_no}`,
    `${user.name} approved a credit note of ${inr(round2(Number(n.amount) + Number(n.tax_amount)))} with tax on bill ${n.invoice.invoice_no}. Enter its number and date.`,
    "info", n.invoice.order.id, `credit-notes/${n.id}`,
  );

const tellCsm = async (n: NoteRow, user: AuthUser, title: string, body: string, tone: string) => {
  for (const id of new Set([n.asked_by, n.invoice.order.created_by]))
    // One that Accounts asked for opens in their own list.
    if (id && id !== user.id) await notifyUser(id, title, body, tone, n.invoice.order.id, id === n.asked_by && n.asker?.role === "ACCOUNTS" ? `credit-notes/${n.id}` : `order/${n.invoice.order.id}`).catch(() => {});
};

/** The note under its order's lock, as it stands now. */
async function locked(tx: Prisma.TransactionClient, id: number): Promise<NoteRow> {
  const first = await tx.creditNote.findUnique({ where: { id }, select: { invoice: { select: { order_id: true } } } });
  if (!first) throw new HttpError(404, "Credit note not found.");
  await lockFinance(tx, first.invoice.order_id);
  return tx.creditNote.findUniqueOrThrow({ where: { id }, include: noteInclude });
}
const settled = (n: NoteRow) => new HttpError(409, `This credit note is already ${n.status === "REQUESTED" ? "waiting for the admin" : n.status.toLowerCase()}. Refresh to see it.`);

/**
 * Issues an approved note: its number and date go on, and the bill's figures move. The caller holds
 * the order's lock and has set the acting user. Returns the order's status.
 */
async function issueNow(tx: Prisma.TransactionClient, n: NoteRow, b: z.infer<typeof issueBody>, issuer: number) {
  if (n.kind === "REBILL" && n.invoice.order.status === "Completed") throw new HttpError(400, "This order was closed meanwhile, so its work cannot be billed again. Reopen the order first.");
  checkDate(n.invoice.billing_date, b.issued_on);
  if (b.tax_amount !== undefined) {
    const others = await tx.creditNote.findMany({ where: { invoice_id: n.invoice_id, id: { not: n.id }, status: { in: [...LIVE_CREDIT] } }, select: { amount: true, tax_amount: true } });
    const { tax } = creditRoom(n.invoice, others);
    if (b.tax_amount > tax + EPSILON) throw new HttpError(400, `Only ${inr(tax)} of tax is left to credit on this bill.`);
  }
  const row = await tx.creditNote.update({
    where: { id: n.id },
    data: { status: "ISSUED", note_no: b.note_no, issued_on: b.issued_on, issued_by: issuer, issued_at: new Date(), ...(b.tax_amount !== undefined ? { tax_amount: b.tax_amount } : {}) },
  });
  await tx.orderChangeLog.create({
    data: { order_id: n.invoice.order.id, changed_by: issuer, field_changed: "Credit note issued", old_value: `Bill ${n.invoice.invoice_no}`, new_value: `${b.note_no}: ${inr(round2(Number(row.amount) + Number(row.tax_amount)))} (${n.kind === "REBILL" ? "to be billed again" : "bill lowered"})` },
  });
  return applyCredits(tx, n.invoice_id);
}
const tellIssued = (row: NoteRow, user: AuthUser) =>
  tellCsm(row, user, `Credit note ${row.note_no} issued: ${row.invoice.order.order_no}`, `${inr(round2(Number(row.amount) + Number(row.tax_amount)))} is taken off bill ${row.invoice.invoice_no}.${row.kind === "REBILL" ? " The work can be billed again." : ""}`, "success");

const decisionBody = z.object({ note: z.string().trim().max(500).nullish(), reason: z.string().trim().max(500).nullish() });

/** POST /api/billing/credit-notes/:id/approve {note?}: the Admin. The Accountant issues it next, unless they gave its number and date. */
export const approveCreditNote = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { note } = read(decisionBody, req.body);
    const { row, issued } = await prisma.$transaction(async (tx) => {
      const n = await locked(tx, idOf(req.params.id));
      if (n.status !== "REQUESTED") throw settled(n);
      if (n.asked_by === user.id) throw new HttpError(403, "You asked for this credit note, so someone else must decide it.");
      await setActor(tx, user.id);
      const row = await tx.creditNote.update({ where: { id: n.id }, data: { status: "APPROVED", decided_by: user.id, decided_at: new Date(), decision_note: note || null }, include: noteInclude });
      if (!row.note_no || !row.issued_on) return { row, issued: false };
      // The Accountant wrote the paper already, so approving it issues it in their name (owner, 2027-01-02).
      await issueNow(tx, row, { note_no: row.note_no, issued_on: row.issued_on }, n.asked_by ?? user.id);
      return { row: await tx.creditNote.findUniqueOrThrow({ where: { id: n.id }, include: noteInclude }), issued: true };
    });
    if (issued) await tellIssued(row, user);
    else {
      await tellAccounts(row, user).catch(() => {});
      await tellCsm(row, user, `Credit note approved: ${row.invoice.order.order_no}`, `Bill ${row.invoice.invoice_no}, ${inr(Number(row.amount))} before tax. Accounts will issue it.${note ? ` Note: ${note}` : ""}`, "success");
    }
    return res.json(noteOut(row, user));
  } catch (err) {
    if (numberTaken(err)) return res.status(409).json({ message: `${NUMBER_TAKEN} Send it back, so Accounts can correct the number.` });
    return fail(res, err, "approveCreditNote");
  }
};

/** POST /api/billing/credit-notes/:id/reject {reason, send_back?}: the Admin on a request, or the Accountant on an approved one. */
export const rejectCreditNote = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const b = read(decisionBody, req.body);
    const reason = b.reason || b.note || "";
    if (reason.length < 3) throw new HttpError(400, "Say why it is rejected.");
    const { row, back } = await prisma.$transaction(async (tx) => {
      const n = await locked(tx, idOf(req.params.id));
      if (n.status !== (user.role === "ACCOUNTS" ? "APPROVED" : "REQUESTED")) throw settled(n);
      await setActor(tx, user.id);
      const row = await tx.creditNote.update({ where: { id: n.id }, data: { status: "REJECTED", decided_by: user.id, decided_at: new Date(), decision_note: reason }, include: noteInclude });
      const back = sendsBack(req) ? await recordReturn(tx, { source: "credit_note", ref_id: n.id, note: reason, returned_by: user.id, user_id: n.asked_by }) : null;
      return { row, back };
    });
    if (back) await tellSentBack(back, user, `credit note on bill ${row.invoice.invoice_no}`, row.invoice.order.id);
    else await tellCsm(row, user, `Credit note rejected: ${row.invoice.order.order_no}`, `${user.name} rejected the credit note on bill ${row.invoice.invoice_no}: ${reason}`, "warning");
    return res.json(noteOut(row, user));
  } catch (err) {
    if (returnFailed(res, err)) return;
    return fail(res, err, "rejectCreditNote");
  }
};

/** POST /api/billing/credit-notes/:id/issue {note_no, issued_on, tax_amount?}: only now do the figures move. */
export const issueCreditNote = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const b = read(issueBody, req.body);
    const { row, status } = await prisma.$transaction(async (tx) => {
      const n = await locked(tx, idOf(req.params.id));
      if (n.status !== "APPROVED") throw settled(n);
      await setActor(tx, user.id);
      const status = await issueNow(tx, n, b, user.id);
      return { row: await tx.creditNote.findUniqueOrThrow({ where: { id: n.id }, include: noteInclude }), status };
    });
    await tellIssued(row, user);
    return res.json({ ...noteOut(row, user), order_status: status });
  } catch (err) {
    if (numberTaken(err)) return res.status(409).json({ message: NUMBER_TAKEN });
    return fail(res, err, "issueCreditNote");
  }
};

/** POST /api/billing/credit-notes/:id/cancel {reason?}: whoever asked, while it waits; an Admin at any time, with a reason. */
export const cancelCreditNote = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const b = read(decisionBody, req.body);
    const reason = b.reason || b.note || "";
    const row = await prisma.$transaction(async (tx) => {
      const n = await locked(tx, idOf(req.params.id));
      const mine = n.status === "REQUESTED" && n.asked_by === user.id;
      if (!mine && user.role === "ACCOUNTS") throw n.asked_by === user.id ? settled(n) : new HttpError(403, "Only an Admin can cancel this credit note.");
      if (!mine && user.role !== "ADMIN") throw n.asked_by === user.id ? settled(n) : new HttpError(404, "Credit note not found.");
      if (!mine && !["APPROVED", "ISSUED"].includes(n.status)) throw settled(n);
      if (!mine && reason.length < 3) throw new HttpError(400, "Say why the credit note is cancelled.");
      const wasIssued = n.status === "ISSUED";
      await setActor(tx, user.id);
      await tx.creditNote.update({ where: { id: n.id }, data: { status: "CANCELLED", ...(mine ? {} : { decided_by: user.id, decided_at: new Date(), decision_note: reason }) } });
      if (wasIssued) {
        await applyCredits(tx, n.invoice_id);
        // The work may have been billed again meanwhile: then this bill cannot come back.
        checkCoverage(await currentFinance(tx, n.invoice.order.id));
        await tx.orderChangeLog.create({ data: { order_id: n.invoice.order.id, changed_by: user.id, field_changed: "Credit note cancelled", old_value: n.note_no ?? "", new_value: reason } });
      }
      return tx.creditNote.findUniqueOrThrow({ where: { id: n.id }, include: noteInclude });
    });
    if (row.decision_note && row.decided_by === user.id) await tellCsm(row, user, `Credit note cancelled: ${row.invoice.order.order_no}`, `${user.name} cancelled the credit note on bill ${row.invoice.invoice_no}: ${row.decision_note}`, "warning");
    return res.json(noteOut(row, user));
  } catch (err) {
    return fail(res, err, "cancelCreditNote");
  }
};

const VIEWS = { waiting: ["REQUESTED"], issue: ["APPROVED"], done: ["ISSUED", "REJECTED", "CANCELLED"] } as const;

/** GET /api/billing/credit-notes?view=waiting|issue|done: a CSM sees those of the orders they answer for. */
export const listCreditNotes = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const mine: Prisma.CreditNoteWhereInput = user.role === "CSM" ? { OR: [{ asked_by: user.id }, { invoice: { order: await csmBillScope(user.id) } }] } : {};
    const view = (Object.keys(VIEWS) as (keyof typeof VIEWS)[]).find((v) => v === req.query.view) ?? "issue";
    const of = (v: keyof typeof VIEWS): Prisma.CreditNoteWhereInput => ({ AND: [mine, { status: { in: [...VIEWS[v]] } }] });
    const [rows, waiting, issue, done] = await Promise.all([
      prisma.creditNote.findMany({ where: of(view), include: noteInclude, orderBy: view === "done" ? { updated_at: "desc" } : { created_at: "asc" }, take: 300 }),
      prisma.creditNote.count({ where: of("waiting") }), prisma.creditNote.count({ where: of("issue") }), prisma.creditNote.count({ where: of("done") }),
    ]);
    return res.json({ view, counts: { waiting, issue, done }, notes: await markReturned("credit_note", rows.map((n) => noteOut(n, user))) });
  } catch (err) {
    return fail(res, err, "listCreditNotes");
  }
};

const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** GET /api/billing/orders/:id/credit-notes: the order's bills with their notes, papers, and what is left to credit. */
export const orderCreditNotes = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const order = await prisma.order.findUnique({
      where: { id: idOf(req.params.id) },
      select: { id: true, order_no: true, client_name: true, created_by: true, client_id: true, status: true, cashCustomer: { select: { name: true } },
        items: { orderBy: [{ order_store_id: "asc" }, { s_no: "asc" }, { id: "asc" }] }, stores: { select: { id: true, s_no: true, store_name: true, location: true, invoice_id: true }, orderBy: { s_no: "asc" } },
        invoices: { include: { creditNotes: { include: noteInclude, orderBy: { id: "desc" } } }, orderBy: [{ billing_date: "asc" }, { id: "asc" }] } },
    });
    if (!order) throw new HttpError(404, "Order not found.");
    if (user.role === "CSM" && !(await answersFor(order, user.id))) throw new HttpError(403, "Only the order's CSM can see its credit notes.");
    const notes = await markReturned("credit_note", order.invoices.flatMap((i) => i.creditNotes.map((n) => noteOut(n, user))));
    const asks = (user.role === "CSM" || user.role === "ADMIN" || user.role === "ACCOUNTS") && !user.view_only;
    const storeOf = new Map(order.stores.map((s) => [s.id, s]));
    return res.json({
      order_no: order.order_no, client_name: order.client_name, cash_name: order.cashCustomer?.name ?? null,
      // Accounts may give the number and date at once; approval then issues it.
      can_number: asks && user.role === "ACCOUNTS",
      bills: order.invoices.map((i) => {
        const room = creditRoom(i, i.creditNotes.filter((n) => isLive(n.status)));
        return {
          id: i.id, invoice_no: i.invoice_no, bill_amount: Number(i.bill_amount), tax_amount: Number(i.tax_amount), credited: round2(Number(i.credit_amount) + Number(i.credit_tax)), payable: billPayable(i),
          billing_date: i.billing_date, promo_name: i.promo_name, made_by_name: i.made_by_name, is_cash: i.is_cash,
          stores: order.stores.filter((s) => s.invoice_id === i.id).map((s) => ({ id: s.id, s_no: s.s_no, store_name: s.store_name, location: s.location })),
          lines: creditLines(order, i.id).map((l) => ({
            id: l.id, s_no: l.s_no, store: storeOf.get(l.order_store_id)?.store_name ?? "", media: l.media, width: Number(l.width_inches), height: Number(l.height_inches), qty: Number(l.qty),
            amount: l.billable, left: round2(Math.min(l.left, Math.max(0, room.amount))),
          })),
          room: room.amount, room_tax: room.tax, can_ask: asks && !i.is_cash && !isNoBill(i) && room.amount >= EPSILON,
          second_copy_on: iso(i.second_copy_on), grn_needed: i.grn_needed, grn_no: i.grn_no, grn_received_on: iso(i.grn_received_on),
          notes: notes.filter((n) => i.creditNotes.some((c) => c.id === n.id)),
        };
      }),
      can_rebill: order.status !== "Completed",
    });
  } catch (err) {
    return fail(res, err, "orderCreditNotes");
  }
};

const papersBody = z.object({
  invoice_ids: z.array(z.number().int().positive()).min(1, "Pick at least one bill.").max(500),
  second_copy_on: day("day the second copy came").nullish(),
  grn_needed: z.boolean().optional(),
  grn_no: z.string().trim().max(60).nullish(),
  grn_received_on: day("day the GRN came").nullish(),
});

/** PUT /api/billing/bill-papers {invoice_ids, second_copy_on?, grn_needed?, grn_no?, grn_received_on?}: only what is sent changes. */
export const setBillPapers = async (req: Request, res: Response) => {
  try {
    const { invoice_ids, ...b } = read(papersBody, req.body);
    const ids = [...new Set(invoice_ids)];
    if (ids.length > 1 && b.grn_no) throw new HttpError(400, "A GRN number belongs to one bill.");
    const got = b.grn_received_on || b.grn_no;
    const data: Prisma.InvoiceUncheckedUpdateManyInput = {
      ...(b.second_copy_on !== undefined ? { second_copy_on: b.second_copy_on } : {}),
      ...(b.grn_no !== undefined ? { grn_no: b.grn_no || null } : {}),
      ...(b.grn_received_on !== undefined ? { grn_received_on: b.grn_received_on } : {}),
      // One that came was needed; one no longer needed keeps nothing.
      ...(b.grn_needed === false ? { grn_needed: false, grn_no: null, grn_received_on: null } : b.grn_needed || got ? { grn_needed: true } : {}),
    };
    if (!Object.keys(data).length) throw new HttpError(400, "Nothing to save.");
    const count = await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      const r = await tx.invoice.updateMany({ where: { id: { in: ids } }, data });
      if (r.count !== ids.length) throw new HttpError(404, "One of these bills is not there any more. Refresh and try again.");
      return r.count;
    });
    return res.json({ ok: true, count });
  } catch (err) {
    return fail(res, err, "setBillPapers");
  }
};
