import { isTheirs } from "../utils/csm-cover";
import { clientCsms, delegated, mayConvertFor } from "../utils/client-owner";
/**
 * Quotations / estimations (owner, 2026-12-14). A CSM quotes the clients they own or back up;
 * the Admin quotes any client; the Operations Head reads all (auth.middleware refuses changes).
 *
 * - Numbered SBDYYMMDD001 when first saved, the count starting again each day.
 * - Lines: store, area, description (the media), W, H, qty and rate; SFT and Amount worked out
 *   here like order lines; 18 % GST on the total.
 * - Rates fill from the client's rate card and may be changed freely: a quotation is an offer.
 * - Draft and Sent can be edited. Approved lines become an order through the normal order API
 *   (the web posts to /api/orders); /converted then records which lines went into which order.
 * - A lead's quotation (owner, 2026-12-27) is in the lead's company name, with no client until
 *   the lead's order is made. Marking it Sent moves the lead on.
 * - Lines can come from Recce measurements (each keeps its RCE260042-01 number) or an Excel upload.
 */
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { safely } from "../middlewares/errors";
import { getSetting, setSetting } from "../utils/app-settings";
import { cardRatesFor } from "../utils/rate-card";
import { lineMoney, perPieceNames, sizeProblem } from "../utils/line-money";
import { outwardProblem, pickableMedia } from "../utils/outward";
import { nextQuoteNo, quotableClients, quotationScope, totals } from "../utils/quotation";
import { measurementNo, recceScope } from "../utils/recce";
import { makeQuotationPdf } from "../services/quotation/pdf";
import { linesTemplate, quotationWorkbook, readLines } from "../services/quotation/excel";
import { contentDisposition } from "../utils/payment-files";
import { LeadRefused, isOpenLead, leadScope, markProposal } from "../utils/leads";
import { TicketRefused, addTicketEvent, workableRequest } from "../utils/client-tickets";

const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
const serverError = (res: Response, where: string, err: unknown) => {
  if (err instanceof LeadRefused || err instanceof TicketRefused) return fail(res, err.status, err.message);
  console.error(`[quotation] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};
const idOf = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const user = (req: Request) => ({ id: req.user!.id, role: req.user!.role });
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Statuses whose lines and header can still change. A sent, approved or lost one is edited when
 * the client asks for changes (2026-12-16): it takes the next revision and goes back to Sent.
 */
const EDITABLE = new Set(["DRAFT", "SENT", "APPROVED", "LOST"]);
/** "QT2612160001 Rev 2" on the PDF, the Excel and their file names. */
export const numberWithRev = (q: { quote_no: string; revision: number }) => (q.revision ? `${q.quote_no} Rev ${q.revision}` : q.quote_no);

const DETAIL = {
  items: { orderBy: { s_no: "asc" } },
  creator: { select: { id: true, name: true, phone: true } },
  client: { select: { id: true, name: true, short_name: true, ...clientCsms } },
  lead: { select: { id: true, lead_no: true, status: true, csm_user_id: true } },
  request: { select: { status: true } },
} satisfies Prisma.QuotationInclude;

export type FullQuotation = Prisma.QuotationGetPayload<{ include: typeof DETAIL }>;

function view(q: FullQuotation, viewer: { id: number; role: string }) {
  const items = q.items.map((i) => ({
    id: i.id,
    s_no: i.s_no,
    store_name: i.store_name,
    area_name: i.area_name,
    description: i.description,
    width_in: Number(i.width_in),
    height_in: Number(i.height_in),
    qty: Number(i.qty),
    total_sft: Number(i.total_sft),
    per_piece: i.per_piece,
    rate: Number(i.rate),
    amount: Number(i.amount),
    measurement_no: i.measurement_no,
    recce_work_id: i.recce_work_id,
    order_id: i.order_id,
    order_no: i.order_no,
  }));
  return {
    id: q.id,
    quote_no: q.quote_no,
    revision: q.revision,
    status: q.status,
    client_id: q.client_id,
    client_name: q.client_name,
    client_label: q.client ? q.client.short_name?.trim() || q.client.name : q.client_name,
    lead: q.lead ? { id: q.lead.id, lead_no: q.lead.lead_no, status: q.lead.status } : null,
    // Only while it is being worked on: a closed request takes no more orders.
    request_id: q.request?.status === "IN_PROGRESS" ? q.request_id : null,
    to_address: q.to_address,
    to_gstin: q.to_gstin,
    attn_title: q.attn_title,
    attn_name: q.attn_name,
    subject: q.subject,
    quote_date: q.quote_date.toISOString().slice(0, 10),
    total: Number(q.total),
    gst: Number(q.gst),
    grand_total: Number(q.grand_total),
    creator: q.creator,
    sent_at: q.sent_at,
    decided_at: q.decided_at,
    created_at: q.created_at,
    updated_at: q.updated_at,
    items,
    can_edit: viewer.role !== "OPERATIONS_HEAD" && EDITABLE.has(q.status),
    can_convert: viewer.role === "ADMIN" || (viewer.role !== "OPERATIONS_HEAD" && (q.client ? mayConvertFor(q.client, viewer.id) : isTheirs(q.lead?.csm_user_id, viewer.id))),
  };
}

export async function findVisible(req: Request, id: number) {
  return prisma.quotation.findFirst({ where: { AND: [{ id }, quotationScope(user(req))] }, include: DETAIL });
}

/* ------------------------------------------------------------------ list, options */

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["DRAFT", "SENT", "APPROVED", "LOST", "CONVERTED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
});

export async function listQuotations(req: Request, res: Response) {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) return fail(res, 400, "Invalid filters.");
  const q = parsed.data;
  try {
    const and: Prisma.QuotationWhereInput[] = [quotationScope(user(req))];
    if (q.status) and.push({ status: q.status });
    if (q.q)
      and.push({
        OR: [
          { quote_no: { contains: q.q, mode: "insensitive" } },
          { client_name: { contains: q.q, mode: "insensitive" } },
          { subject: { contains: q.q, mode: "insensitive" } },
          { items: { some: { store_name: { contains: q.q, mode: "insensitive" } } } },
        ],
      });
    const where = { AND: and };
    const [total, rows] = await Promise.all([
      prisma.quotation.count({ where }),
      prisma.quotation.findMany({
        where,
        orderBy: [{ created_at: "desc" }],
        skip: (q.page - 1) * q.page_size,
        take: q.page_size,
        include: { creator: { select: { id: true, name: true } }, client: { select: { name: true, short_name: true } }, lead: { select: { lead_no: true } }, _count: { select: { items: true } } },
      }),
    ]);
    res.json({
      total,
      page: q.page,
      page_size: q.page_size,
      quotations: rows.map((r) => ({
        id: r.id,
        quote_no: r.quote_no,
        status: r.status,
        client_name: r.client_name,
        client_label: r.client ? r.client.short_name?.trim() || r.client.name : r.client_name,
        lead_no: r.lead?.lead_no ?? null,
        subject: r.subject,
        quote_date: r.quote_date.toISOString().slice(0, 10),
        lines: r._count.items,
        grand_total: Number(r.grand_total),
        creator: r.creator,
      })),
    });
  } catch (err) {
    serverError(res, "list", err);
  }
}

/** The clients this user may quote, with what fills the quotation's header, and the media names. */
export async function quotationOptions(req: Request, res: Response) {
  try {
    const [clients, media, areas] = await Promise.all([
      prisma.client.findMany({
        where: quotableClients(user(req)),
        orderBy: { name: "asc" },
        select: { id: true, code: true, name: true, short_name: true, address: true, gstin: true, contact_person: true },
      }),
      prisma.media.findMany({ where: { is_active: true, AND: [pickableMedia(user(req).role)] }, orderBy: { name: "asc" }, select: { name: true } }),
      activeAreas(),
    ]);
    // The Locations are sent whole so the form can flag an uploaded or Recce area that is not
    // among them; the picker itself searches /masters/locations.
    res.json({ clients, media: media.map((m) => m.name), areas });
  } catch (err) {
    serverError(res, "options", err);
  }
}

/** The client's rate card as { media name in lower case: rate }, for filling line rates. */
export async function clientRates(req: Request, res: Response) {
  const id = idOf(req.query.client_id);
  if (!id) return fail(res, 400, "Pick a client.");
  try {
    const client = await prisma.client.findFirst({ where: { AND: [{ id }, quotableClients(user(req))] }, select: { name: true } });
    if (!client) return fail(res, 404, "Client not found.");
    const rates = await cardRatesFor(client.name);
    res.json({ rates: Object.fromEntries([...rates.entries()].map(([k, v]) => [k, v.rate])) });
  } catch (err) {
    serverError(res, "rates", err);
  }
}

/**
 * Measurements of the picked Recces, as quotation lines (owner, 2026-12-14: "a recce can also
 * be converted into estimation"). All must be submitted, visible to the user and of one client.
 */
export async function recceLines(req: Request, res: Response) {
  const ids = String(req.query.ids ?? "")
    .split(",")
    .map((s) => idOf(s.trim()))
    .filter((n): n is number => !!n);
  if (!ids.length || ids.length > 50) return fail(res, 400, "Pick 1 to 50 Recces.");
  try {
    const recces = await prisma.recce.findMany({
      where: { AND: [{ id: { in: ids } }, recceScope(user(req)), { status: "SUBMITTED" }] },
      include: { works: { orderBy: { seq: "asc" } } },
    });
    if (recces.length !== new Set(ids).size) return fail(res, 404, "Some of the picked Recces were not found or are not submitted.");
    const clientId = recces[0].client_id;
    const leadId = clientId ? null : recces[0].lead_id;
    const same = recces.every((r) => r.client_id === clientId && (clientId || r.lead_id === leadId));
    if (!same || (!clientId && !leadId)) return fail(res, 400, "Pick Recces of one client to make one quotation.");
    const order = new Map(ids.map((id, i) => [id, i]));
    recces.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    res.json({
      client_id: clientId,
      lead_id: leadId,
      lines: recces.flatMap((r) =>
        r.works.map((w, i) => ({
          recce_work_id: w.id,
          measurement_no: measurementNo(r.recce_no, i),
          recce_no: r.recce_no,
          store_name: r.store_name,
          area_name: r.area_name,
          description: w.media_name,
          width_in: Number(w.width_in),
          height_in: Number(w.height_in),
          qty: w.qty,
          placement: w.placement,
        })),
      ),
    });
  } catch (err) {
    serverError(res, "recce lines", err);
  }
}

/** GET /lines-template?client_id= or ?lead_id= : the sheet for uploading lines, in that company's name. */
export async function linesTemplateFile(req: Request, res: Response) {
  const clientId = idOf(req.query.client_id);
  const leadId = idOf(req.query.lead_id);
  if (!clientId && !leadId) return fail(res, 400, "Pick the client first.");
  try {
    const company = clientId
      ? (await prisma.client.findFirst({ where: { AND: [{ id: clientId }, quotableClients(user(req))] }, select: { name: true } }))?.name
      : (await prisma.lead.findFirst({ where: { AND: [{ id: leadId! }, leadScope(user(req))] }, select: { company_name: true } }))?.company_name;
    if (!company) return fail(res, 404, "Client not found.");
    const [areas, media] = await Promise.all([
      activeAreas(),
      prisma.media.findMany({ where: { is_active: true, AND: [pickableMedia(user(req).role)] }, orderBy: { name: "asc" }, select: { name: true } }),
    ]);
    res.setHeader("Content-Type", XLSX_MIME);
    res.setHeader("Content-Disposition", contentDisposition("Quotation lines template.xlsx", true));
    res.send(linesTemplate({ client: company, areas, media: media.map((m) => m.name) }));
  } catch (err) {
    serverError(res, "lines template", err);
  }
}

/** Reads an uploaded sheet of lines for the form; nothing is saved. */
export const importLines = safely(async (req, res) => {
  const buf = req.body;
  if (!buf || !Buffer.isBuffer(buf) || !buf.length) return fail(res, 400, "No file received. Upload the .xlsx file.");
  const out = readLines(buf, await perPieceNames());
  // With only wrong rows, the page shows them to correct; the file itself being wrong is refused.
  if (!out.lines.length && out.problems.length && !out.errors?.length) return res.status(400).json({ message: out.problems[0], problems: out.problems });
  res.json(out);
});

/* ------------------------------------------------------------------ create, edit */

const twoPlaces = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const money = (label: string) =>
  z.coerce.number().positive(`${label} must be more than 0.`).max(99_999_999).refine(twoPlaces, `${label} can have at most 2 decimal places.`);

const lineBody = z.object({
  store_name: z.string().trim().min(1, "Every line needs a store name.").max(100),
  area_name: z.string().trim().min(1, "Every line needs an area.").max(100),
  description: z.string().trim().min(1, "Every line needs a description.").max(200),
  // 0 only for a line item charged by the piece (priced).
  width_in: z.union([z.literal(0), money("Width")]).default(0),
  height_in: z.union([z.literal(0), money("Height")]).default(0),
  qty: money("Qty"),
  rate: money("Rate"),
  measurement_no: z.string().trim().max(30).nullish(),
  recce_work_id: z.number().int().positive().nullish(),
});

const quoteBody = z.object({
  /** One of the two: a client, or a lead whose company is not a client yet. */
  client_id: z.number().int().positive().nullish(),
  lead_id: z.number().int().positive().nullish(),
  /** A new quotation for a client's request (owner, 2026-12-27). */
  request_id: z.number().int().positive().nullish(),
  to_address: z.string().trim().max(500).default(""),
  to_gstin: z.string().trim().toUpperCase().max(20).default(""),
  attn_title: z.enum(["Mr.", "Ms."]).default("Mr."),
  attn_name: z.string().trim().max(100).default(""),
  subject: z.string().trim().min(1, "Write the subject.").max(300),
  quote_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  items: z.array(lineBody).min(1, "Add at least one line.").max(300),
});

/** The lines with SFT and Amount worked out here, and the quotation's totals. */
function priced(items: z.infer<typeof lineBody>[], byPiece: (name: string) => boolean) {
  const lines = items.map((it, i) => ({
    s_no: i + 1,
    store_name: it.store_name,
    area_name: it.area_name,
    description: it.description,
    width_in: it.width_in,
    height_in: it.height_in,
    qty: it.qty,
    rate: it.rate,
    measurement_no: it.measurement_no ?? null,
    recce_work_id: it.recce_work_id ?? null,
    per_piece: byPiece(it.description),
    ...lineMoney({ width: it.width_in, height: it.height_in, qty: it.qty, rate: it.rate, per_piece: byPiece(it.description) }),
  }));
  return { lines, sums: totals(lines.map((l) => l.amount)) };
}

const activeAreas = async () =>
  (await prisma.area.findMany({ where: { is_active: true }, orderBy: { name: "asc" }, select: { name: true } })).map((a) => a.name);

/**
 * Every line's area must be one of the Locations (owner, 2026-12-15), so Make order never fails
 * on it. Returns the lines with the Locations' spelling, or the first line whose area is not there.
 */
async function withListedAreas<T extends { area_name: string }>(items: T[]): Promise<{ items: T[] } | { error: string }> {
  const byKey = new Map((await activeAreas()).map((n) => [n.trim().toLowerCase(), n]));
  const out: T[] = [];
  for (const [i, it] of items.entries()) {
    const name = byKey.get(it.area_name.trim().toLowerCase());
    if (!name) return { error: `Line ${i + 1}: the area "${it.area_name}" is not in Locations. Pick it from the list, or ask the Admin to add it.` };
    out.push({ ...it, area_name: name });
  }
  return { items: out };
}

const todayIst = () => new Date(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));

const firstIssue = (e: z.ZodError) => e.issues[0]?.message || "Check the quotation.";

/** Whose quotation it is: a client this user may quote, or an open lead of theirs. */
async function partyOf(req: Request, b: { client_id?: number | null; lead_id?: number | null }) {
  if (b.lead_id) {
    const lead = await prisma.lead.findFirst({ where: { AND: [{ id: b.lead_id }, leadScope(user(req))] }, select: { id: true, lead_no: true, company_name: true, status: true } });
    if (!lead) throw new LeadRefused(403, "This lead is not yours. Reload and try again.");
    if (lead.status === "CONVERTED") throw new LeadRefused(409, `Lead ${lead.lead_no} is already an order. Make the quotation for its client.`);
    if (!isOpenLead(lead.status)) throw new LeadRefused(409, `Lead ${lead.lead_no} is closed as lost. It must be reopened first.`);
    return { client_id: null, client_name: lead.company_name, lead_id: lead.id };
  }
  if (!b.client_id) throw new LeadRefused(400, "Pick a client.");
  const client = await prisma.client.findFirst({ where: { AND: [{ id: b.client_id }, quotableClients(user(req))] }, select: { id: true, name: true } });
  if (!client) throw new LeadRefused(403, "You can quote only the clients you look after.");
  return { client_id: client.id, client_name: client.name };
}

export async function createQuotation(req: Request, res: Response) {
  const parsed = quoteBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const b = parsed.data;
  try {
    const party = await partyOf(req, b);
    const listed = await withListedAreas(b.items);
    if ("error" in listed) return fail(res, 400, listed.error);
    const byPiece = await perPieceNames();
    const noSize = listed.items.map((i) => sizeProblem({ media: i.description, width: i.width_in, height: i.height_in }, byPiece(i.description))).find(Boolean);
    if (noSize) return fail(res, 400, noSize);
    // Said now: the order made from it would be refused (owner, 2027-01-02).
    const outward = await outwardProblem(user(req).role, listed.items.map((i) => i.description));
    if (outward) return fail(res, 400, outward);
    const { lines, sums } = priced(listed.items, byPiece);
    const q = await prisma.$transaction(async (tx) => {
      if (b.request_id) await workableRequest(tx, b.request_id, req.user!, party.client_id);
      return tx.quotation.create({
        data: {
          quote_no: await nextQuoteNo(tx),
          ...party,
          request_id: b.request_id ?? null,
          to_address: b.to_address,
          to_gstin: b.to_gstin,
          attn_title: b.attn_title,
          attn_name: b.attn_name,
          subject: b.subject,
          quote_date: b.quote_date ? new Date(b.quote_date) : todayIst(),
          ...sums,
          created_by: req.user!.id,
          items: { create: lines },
        },
        include: DETAIL,
      });
    });
    res.status(201).json(view(q, user(req)));
  } catch (err) {
    serverError(res, "create", err);
  }
}

export async function updateQuotation(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid quotation.");
  const parsed = quoteBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const b = parsed.data;
  try {
    const old = await findVisible(req, id);
    if (!old) return fail(res, 404, "Quotation not found.");
    if (!EDITABLE.has(old.status)) return fail(res, 409, "A converted quotation cannot be changed. Make a new one for the client.");
    const revised = old.status !== "DRAFT";
    // A lead's quotation stays the lead's until the lead's order names the client.
    const party = await partyOf(req, old.lead_id && !old.client_id ? { lead_id: old.lead_id } : { client_id: b.client_id });
    const listed = await withListedAreas(b.items);
    if ("error" in listed) return fail(res, 400, listed.error);
    const byPiece = await perPieceNames();
    const noSize = listed.items.map((i) => sizeProblem({ media: i.description, width: i.width_in, height: i.height_in }, byPiece(i.description))).find(Boolean);
    if (noSize) return fail(res, 400, noSize);
    // A line item the quotation already has may stay on it.
    const had = new Set((await prisma.quotationItem.findMany({ where: { quotation_id: id }, select: { description: true } })).map((i) => i.description.trim().toLowerCase()));
    const outward = await outwardProblem(user(req).role, listed.items.map((i) => i.description).filter((d) => !had.has(d.trim().toLowerCase())));
    if (outward) return fail(res, 400, outward);
    const { lines, sums } = priced(listed.items, byPiece);
    const q = await prisma.$transaction(async (tx) => {
      await tx.quotationItem.deleteMany({ where: { quotation_id: id } });
      if (revised && old.lead_id) await markProposal(tx, old.lead_id, "QUOTED", `Quotation ${old.quote_no} Rev ${old.revision + 1} sent`, req.user!.id);
      return tx.quotation.update({
        where: { id },
        data: {
          ...party,
          to_address: b.to_address,
          to_gstin: b.to_gstin,
          attn_title: b.attn_title,
          attn_name: b.attn_name,
          subject: b.subject,
          ...(b.quote_date ? { quote_date: new Date(b.quote_date) } : {}),
          ...sums,
          ...(revised ? { revision: { increment: 1 }, status: "SENT" as const, decided_at: null } : {}),
          items: { create: lines },
        },
        include: DETAIL,
      });
    });
    res.json(view(q, user(req)));
  } catch (err) {
    serverError(res, "update", err);
  }
}

export async function getQuotation(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid quotation.");
  try {
    const q = await findVisible(req, id);
    if (!q) return fail(res, 404, "Quotation not found.");
    res.json(view(q, user(req)));
  } catch (err) {
    serverError(res, "get", err);
  }
}

/** Only a draft can be deleted; a sent quotation is marked Lost instead. */
export async function deleteQuotation(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid quotation.");
  try {
    const q = await findVisible(req, id);
    if (!q) return fail(res, 404, "Quotation not found.");
    if (q.status !== "DRAFT") return fail(res, 409, "Only a draft can be deleted. Mark a sent quotation as Lost instead.");
    await prisma.quotation.delete({ where: { id } });
    res.json({ ok: true });
  } catch (err) {
    serverError(res, "delete", err);
  }
}

/** Draft -> Sent -> Approved or Lost, and back where it makes sense. Converted is set by /converted only. */
const NEXT: Record<string, string[]> = {
  DRAFT: ["SENT"],
  SENT: ["APPROVED", "LOST", "DRAFT"],
  APPROVED: ["SENT", "LOST"],
  LOST: ["SENT"],
  CONVERTED: [],
};

/** What marking a quotation Sent also does: its request and its lead move on. */
export async function noteSent(tx: Prisma.TransactionClient, q: FullQuotation, userId: number) {
  if (q.request_id) await addTicketEvent(tx, q.request_id, `Quotation ${numberWithRev(q)} sent`, userId);
  if (q.lead_id) await markProposal(tx, q.lead_id, "QUOTED", `Quotation ${numberWithRev(q)} sent`, userId);
}

export async function setStatus(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = z.object({ status: z.enum(["DRAFT", "SENT", "APPROVED", "LOST"]) }).safeParse(req.body);
  if (!id || !parsed.success) return fail(res, 400, "Invalid request.");
  const to = parsed.data.status;
  try {
    const q = await findVisible(req, id);
    if (!q) return fail(res, 404, "Quotation not found.");
    if (!NEXT[q.status].includes(to)) return fail(res, 409, `A ${q.status.toLowerCase()} quotation cannot be marked ${to.toLowerCase()}.`);
    const now = new Date();
    const out = await prisma.$transaction(async (tx) => {
      if (to === "SENT") await noteSent(tx, q, req.user!.id);
      return tx.quotation.update({
        where: { id },
        data: { status: to, ...(to === "SENT" ? { sent_at: q.sent_at ?? now } : {}), ...(to === "APPROVED" || to === "LOST" ? { decided_at: now } : {}) },
        include: DETAIL,
      });
    });
    res.json(view(out, user(req)));
  } catch (err) {
    serverError(res, "status", err);
  }
}

/**
 * Records that the picked lines went into an order the web just made through /api/orders.
 * The order must be of the same client, and the lines not already converted.
 */
export async function markConverted(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = z.object({ order_id: z.number().int().positive(), item_ids: z.array(z.number().int().positive()).min(1).max(300) }).safeParse(req.body);
  if (!id || !parsed.success) return fail(res, 400, "Invalid request.");
  try {
    const q = await findVisible(req, id);
    if (!q) return fail(res, 404, "Quotation not found.");
    if (q.status !== "APPROVED" && q.status !== "CONVERTED") return fail(res, 409, "Mark the quotation Approved before making an order.");
    const order = await prisma.order.findUnique({ where: { id: parsed.data.order_id }, select: { id: true, order_no: true, client_id: true, created_by: true } });
    if (!order?.client_id || order.client_id !== q.client_id) return fail(res, 400, "This order must be linked to the same client.");
    const actor = user(req);
    const allowed =
      actor.role === "ADMIN" ||
      (order.created_by === actor.id
        ? !q.client || mayConvertFor(q.client, actor.id)
        : await delegated(prisma, order.client_id, actor.id, "backup_conversion"));
    if (!allowed)
      return fail(res, 403, "Only the client's CSM, the order owner, an authorised backup or Admin can convert these lines.");
    const picked = q.items.filter((i) => parsed.data.item_ids.includes(i.id));
    if (picked.length !== new Set(parsed.data.item_ids).size) return fail(res, 400, "Some lines are not on this quotation.");
    if (picked.some((i) => i.order_id)) return fail(res, 409, "Some lines are already in an order.");
    const linked = await prisma.$transaction(async tx => {
      const locked = await tx.$queryRaw<{client_id:number,created_by:number}[]>`SELECT client_id,created_by FROM "Order" WHERE id=${order.id} FOR UPDATE`;
      if (locked[0]?.client_id !== order.client_id || locked[0]?.created_by !== order.created_by) return false;
      const quote = await tx.quotation.updateMany({where:{id,client_id:order.client_id,status:{in:["APPROVED","CONVERTED"]}},data:{status:"CONVERTED"}});
      if (!quote.count) return false;
      const saved = await tx.quotationItem.updateMany({where:{quotation_id:id,id:{in:picked.map(i=>i.id)},order_id:null},data:{order_id:order.id,order_no:order.order_no}});
      if (saved.count !== picked.length) throw new Error("quote-conflict");
      return true;
    }).catch(error => { if(error.message==="quote-conflict") return false; throw error; });
    if (!linked) return fail(res,409,"Order or quote changed. Reload before converting.");
    const out = await findVisible(req, id);
    res.json(view(out!, user(req)));
  } catch (err) {
    serverError(res, "converted", err);
  }
}

/* ------------------------------------------------------------------ files */

/** The PDF the client gets, and its file name. */
export async function quotationFile(q: FullQuotation, viewer: { id: number; role: string }) {
  const v = view(q, viewer);
  const data = await makeQuotationPdf({
    ...v,
    quote_no: numberWithRev(q),
    quote_date: q.quote_date,
    signer: { name: q.creator.name, phone: q.creator.phone ?? "" },
    text: await getSetting("quotation_text"),
  });
  return { name: `${numberWithRev(q)} ${v.client_label}.pdf`, data };
}

export async function quotationPdf(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid quotation.");
  try {
    const q = await findVisible(req, id);
    if (!q) return fail(res, 404, "Quotation not found.");
    const pdf = await quotationFile(q, user(req));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", contentDisposition(pdf.name, req.query.inline !== "1"));
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdf.data);
  } catch (err) {
    serverError(res, "pdf", err);
  }
}

export async function quotationXlsx(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid quotation.");
  try {
    const q = await findVisible(req, id);
    if (!q) return fail(res, 404, "Quotation not found.");
    const v = view(q, user(req));
    res.setHeader("Content-Type", XLSX_MIME);
    res.setHeader("Content-Disposition", contentDisposition(`${numberWithRev(q)} ${v.client_label}.xlsx`, true));
    res.send(quotationWorkbook({ ...v, quote_no: numberWithRev(q), quote_date: q.quote_date }));
  } catch (err) {
    serverError(res, "xlsx", err);
  }
}

/* ------------------------------------------------------------------ settings */

export async function getQuotationText(_req: Request, res: Response) {
  try {
    res.json(await getSetting("quotation_text"));
  } catch (err) {
    serverError(res, "settings", err);
  }
}

export async function updateQuotationText(req: Request, res: Response) {
  try {
    const ok = await setSetting("quotation_text", req.body, req.user!.id);
    if (!ok) return fail(res, 400, "Check the quotation text: every field within its length, and the validity 1 to 365 days.");
    res.json(await getSetting("quotation_text"));
  } catch (err) {
    serverError(res, "settings", err);
  }
}
