import { clientCsms, csmShown } from "../utils/client-owner";
import { writeBook } from "../utils/title-book";
import { randomUUID } from "crypto";
import { Request, Response } from "express";
import * as xlsx from "xlsx";
import type { ApprovalReturn } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { notifyRole, notifyUser, sentence } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { resolveReturn, ReturnError, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { addDraft } from "../services/upload-drafts";
import { emptyLookup, missingFrom, type MasterName } from "../utils/lookups";
import { hidesOutward, outwardNames, pickableMedia } from "../utils/outward";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { blockedClients, type RowProblem } from "../utils/upload-problems";
import { withListChecks } from "../utils/order-template";
import { settleHeldByCard } from "../services/low-rate";
import { serializeDecimals } from "../utils/serialize";
import { todayIST } from "../utils/work-allocation";
import { cardRatesFor, dayOf, managesCard, mayPriceFrom, rateCardClientWhere } from "../utils/rate-card";
import {
  CardError,
  VARIES,
  approveClientCard,
  byStandard,
  liveChanges,
  liveRates,
  noticeCardWaiting,
  rateGate,
  refuseRates,
  rejectClientCard,
  supersede,
  undoLiveChange,
  waitingCards,
  waitingCount,
} from "../utils/rate-card-approval";

/**
 * Rate cards per client and line item. The admin's entries go live at once; a CSM's wait for
 * approval. A CSM sees, downloads and uploads only the clients they manage (rateCardClientWhere);
 * the admin, every client. The admin's upload goes live at once; a CSM's rates that need the admin
 * wait as one batch per client (2026-12-14).
 *
 * 2026-12-27 (owner): an upload adds and updates the line items it lists; every other rate stays.
 * The page uploads for one picked client, whose template lists every line item, or in bulk.
 *
 * 2026-12-20 (owner): the admin approves a client's card once, as one item (its first card, or a
 * whole new card a CSM uploads). After that a CSM's single rates go live at once, and the admin
 * gets a daily summary with an Undo on each (utils/rate-card-approval.ts).
 *
 * 2026-12-22 (owner): with a standard rate on the line item, only a rate below it waits. Since
 * 2026-12-29 a line item with none never waits.
 */

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-11-22.")
  .optional();

const createSchema = z.object({
  client_name: z.string().trim().min(1, "Pick the client."),
  media: z.string().trim().min(1, "Pick the line item."),
  rate: z.coerce.number().positive("The rate must be more than zero.").max(10_000_000),
  effective_from: isoDay,
  note: z.string().trim().max(500).optional().nullable(),
});

const updateSchema = z.object({
  rate: z.coerce.number().positive().max(10_000_000).optional(),
  effective_from: isoDay,
  note: z.string().trim().max(500).optional().nullable(),
});

const decideSchema = z.object({
  rate: z.coerce.number().positive().max(10_000_000).optional(),
  note: z.string().trim().max(500).optional().nullable(),
});

const include = {
  client: { select: { id: true, name: true, code: true } },
  media: { select: { id: true, name: true } },
  creator: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
} as const;

const out = (r: any, currentIds?: Set<number>) =>
  serializeDecimals({
    id: r.id,
    client: r.client,
    media: r.media,
    rate: r.rate,
    effective_from: r.effective_from.toISOString().slice(0, 10),
    status: r.status,
    note: r.note,
    creator: r.creator,
    decider: r.decider,
    decided_at: r.decided_at,
    decision_note: r.decision_note,
    batch: r.batch ?? null,
    replaced_at: r.replaced_at ?? null,
    created_at: r.created_at,
    in_force: currentIds ? currentIds.has(r.id) : undefined,
  });

async function findNames(clientName: string, media: string) {
  const [client, item] = await Promise.all([
    prisma.client.findFirst({
      where: { name: { equals: clientName, mode: "insensitive" } },
    }),
    prisma.media.findFirst({
      where: { name: { equals: media, mode: "insensitive" }, is_active: true },
    }),
  ]);
  return { client, item };
}

/** The entries in force today, one per client and line item: id to client id. */
async function inForceRows(clientIds?: number[]) {
  const rows = await prisma.rateCard.findMany({
    where: {
      status: "ACTIVE",
      effective_from: { lte: dayOf(todayIST()) },
      ...(clientIds ? { client_id: { in: clientIds } } : {}),
    },
    orderBy: [{ effective_from: "desc" }, { id: "desc" }],
    select: { id: true, client_id: true, media_id: true },
  });
  const seen = new Set<string>();
  const byId = new Map<number, number>();
  for (const r of rows) {
    const k = `${r.client_id}:${r.media_id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    byId.set(r.id, r.client_id);
  }
  return byId;
}

const inForceIds = async () => new Set((await inForceRows()).keys());

/** GET /api/rate-cards?client=&status= — every entry, newest first, with the one in force marked. */
export const listRateCards = async (req: Request, res: Response) => {
  try {
    const client = typeof req.query.client === "string" ? req.query.client.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "";
    const rows = await prisma.rateCard.findMany({
      where: {
        client: {
          ...rateCardClientWhere(req.user!),
          ...(client ? { name: { equals: client, mode: "insensitive" } } : {}),
        },
        // Replaced rows are history: shown only when asked for.
        ...(status === "PENDING" ||
        status === "ACTIVE" ||
        status === "REJECTED" ||
        status === "REPLACED"
          ? { status }
          : { status: { not: "REPLACED" } }),
      },
      include,
      orderBy: [
        { client: { name: "asc" } },
        { media: { name: "asc" } },
        { effective_from: "desc" },
        { id: "desc" },
      ],
      take: 3000,
    });
    const current = await inForceIds();
    return res.json({ rates: rows.map((r) => out(r, current)) });
  } catch (err) {
    console.error("listRateCards", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/rate-cards/clients — the clients this user may pick on the rate card page, each with
 * how many rates it has in force and how many wait for approval.
 */
export const listRateCardClients = async (req: Request, res: Response) => {
  try {
    const clients = await prisma.client.findMany({
      where: rateCardClientWhere(req.user!),
      select: {
        id: true,
        name: true,
        code: true,
        is_house: true,
        ...clientCsms,
      },
      orderBy: { name: "asc" },
    });
    const ids = clients.map((c) => c.id);
    const [live, waiting] = await Promise.all([
      inForceRows(ids),
      prisma.rateCard.groupBy({
        by: ["client_id"],
        where: { client_id: { in: ids }, status: "PENDING" },
        _count: { _all: true },
      }),
    ]);
    const liveOf = new Map<number, number>();
    for (const clientId of live.values()) liveOf.set(clientId, (liveOf.get(clientId) ?? 0) + 1);
    const waitingOf = new Map(waiting.map((w) => [w.client_id, w._count._all]));
    return res.json({
      clients: clients.map((c) => ({
        id: c.id,
        name: c.name,
        code: c.code,
        is_house: c.is_house,
        csm: csmShown(c),
        rates: liveOf.get(c.id) ?? 0,
        waiting: waitingOf.get(c.id) ?? 0,
      })),
    });
  } catch (err) {
    console.error("listRateCardClients", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/rate-cards/count — waiting for the admin: one per client card (2026-12-20). */
export const rateCardCount = async (_req: Request, res: Response) => {
  try {
    const cards = await prisma.rateCard.groupBy({
      by: ["client_id"],
      where: { status: "PENDING" },
    });
    return res.json({ pending: cards.length });
  } catch (err) {
    console.error("rateCardCount", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/rate-cards/standards — the standard rate per line item, and those that vary by job. */
export const listStandards = async (req: Request, res: Response) => {
  try {
    const media = await prisma.media.findMany({
      where: { is_active: true, AND: [pickableMedia(req.user!.role)], OR: [{ standard_rate: { not: null } }, { rate_varies: true }, { per_piece: true }] },
      select: { name: true, standard_rate: true, rate_varies: true, per_piece: true },
      orderBy: { name: "asc" },
    });
    return res.json({ items: media.map((m) => ({ media: m.name, standard: m.standard_rate == null ? null : Number(m.standard_rate), has_standard: m.standard_rate != null, varies: m.rate_varies, per_piece: m.per_piece })) });
  } catch (err) {
    console.error("listStandards", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/rate-cards/lookup?client=&date=&order_id= — the rates an order line takes, by line
 * item. A client this CSM may not open an order for gives none (mayPriceFrom).
 */
export const lookupRates = async (req: Request, res: Response) => {
  try {
    const client = typeof req.query.client === "string" ? req.query.client.trim() : "";
    const orderId = Number(req.query.order_id);
    if (!client || !(await mayPriceFrom(req.user!, client, Number.isInteger(orderId) ? orderId : undefined)))
      return res.json({ rates: [] });
    const date =
      typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : todayIST();
    const rates = await cardRatesFor(client, date);
    return res.json({
      rates: [...rates.values()].map((r) => ({
        media: r.media,
        rate: r.rate,
        effective_from: r.effective_from.toISOString().slice(0, 10),
      })),
    });
  } catch (err) {
    console.error("lookupRates", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/rate-cards — live at once for the admin. A CSM's goes live at once when the client
 * already has a live card; otherwise it joins the client's new card, which the admin approves
 * as one item (a second rate for the same line item replaces the first one waiting).
 */
export const createRateCard = async (req: Request, res: Response) => {
  try {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success)
      return res
        .status(400)
        .json({
          message: parsed.error.issues[0]?.message ?? "Invalid input",
          errors: sanitizeZodErrors(parsed.error),
        });
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";
    const { client, item } = await findNames(parsed.data.client_name, parsed.data.media);
    if (!client)
      return res
        .status(400)
        .json({
          message: `${parsed.data.client_name} is not an active client in the Master Library.`,
        });
    if (!item)
      return res
        .status(400)
        .json({
          message: `${parsed.data.media} is not an active line item in the Master Library.`,
        });
    if (!isAdmin && !(await managesCard(prisma, user, client.id))) {
      return res
        .status(403)
        .json({ message: `${client.name}'s rate card is managed by its CSM or the admin.` });
    }
    if (item.rate_varies) return res.status(400).json({ message: `${item.name}: ${VARIES} Type it on each order.` });
    if (hidesOutward(user.role) && (await outwardNames())(item.name)) return res.status(400).json({ message: `${item.name}: ${NO_OUTWARD_RATE}` });
    const from = parsed.data.effective_from ?? todayIST();
    // Only a rate below the standard waits.
    const gate = await rateGate(client.id);
    const standard = gate.standard(item.id);
    const live = isAdmin || gate.goesLive(item.id, parsed.data.rate);
    if (!live) {
      const wasWaiting = (await waitingCount(prisma, client.id)) > 0;
      const same = await prisma.rateCard.findFirst({
        where: { client_id: client.id, media_id: item.id, status: "PENDING", batch: null },
      });
      const saved = same
        ? await prisma.rateCard.update({
            where: { id: same.id },
            data: {
              rate: parsed.data.rate,
              effective_from: dayOf(from),
              note: parsed.data.note || null,
              created_by: user.id,
            },
            include,
          })
        : await prisma.rateCard.create({
            data: {
              client_id: client.id,
              media_id: item.id,
              rate: parsed.data.rate,
              effective_from: dayOf(from),
              note: parsed.data.note || null,
              status: "PENDING",
              created_by: user.id,
            },
            include,
          });
      await noticeCardWaiting(
        client,
        user,
        wasWaiting,
        standard != null ? `${user.name} asks for ${item.name} at ₹${parsed.data.rate}, below the allowed rate.` : undefined,
      );
      return res.status(201).json({ rate: out(saved), live: false, standard, has_standard: standard != null });
    }
    const [, created] = await prisma.$transaction([
      // This rate takes the place of one still waiting for the same line item.
      prisma.rateCard.updateMany({
        where: { client_id: client.id, media_id: item.id, status: "PENDING", batch: null },
        data: { status: "REJECTED", decided_at: new Date(), decision_note: "Replaced by a newer rate." },
      }),
      prisma.rateCard.create({
      data: {
        client_id: client.id,
        media_id: item.id,
        rate: parsed.data.rate,
        effective_from: dayOf(from),
        note: parsed.data.note || null,
        status: "ACTIVE",
        created_by: user.id,
        // A CSM's live change has no decider: it shows in the admin's daily summary.
        ...(isAdmin ? { decided_by: user.id, decided_at: new Date() } : standard != null ? byStandard() : {}),
      },
      include,
      }),
    ]);
    return res.status(201).json({ rate: out(created), live: true });
  } catch (err) {
    console.error("createRateCard", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const againSchema = z.object({
  rates: z.array(z.object({ media: createSchema.shape.media, rate: createSchema.shape.rate, effective_from: isoDay })).min(1, "Give at least one rate.").max(500),
  note: createSchema.shape.note,
});

/**
 * POST /api/my-requests/returns/:id/again for rates sent back: all of them corrected and sent again
 * together. As in createRateCard, a rate that needs nobody goes live and the rest wait as one card.
 */
export const askRatesAgain = async (back: ApprovalReturn, req: Request, res: Response) => {
  const user = req.user!;
  const parsed = againSchema.safeParse(req.body);
  if (!parsed.success) throw new ReturnError(400, parsed.error.issues[0]?.message ?? "Check the rates.");
  const client = (await prisma.rateCard.findUnique({ where: { id: back.ref_id }, select: { client: { select: { id: true, name: true, is_active: true } } } }))?.client;
  if (!client?.is_active) throw new ReturnError(409, "This client is not in use any more.");
  if (!(await managesCard(prisma, user, client.id))) throw new ReturnError(403, `${client.name}'s rate card is managed by its CSM or the admin.`);
  const items = new Map<number, { name: string; rate: number; from: string }>();
  for (const r of parsed.data.rates) {
    const { item } = await findNames(client.name, r.media);
    if (!item) throw new ReturnError(400, `${r.media} is not an active line item in the Master Library.`);
    if (item.rate_varies) throw new ReturnError(400, `${item.name}: ${VARIES} Type it on each order.`);
    if (items.has(item.id)) throw new ReturnError(400, `${item.name} is there twice.`);
    items.set(item.id, { name: item.name, rate: r.rate, from: r.effective_from ?? todayIST() });
  }
  // It may have been on the card before it became an outward item.
  const isOutward = hidesOutward(user.role) ? await outwardNames() : () => false;
  const outward = [...items.values()].find((i) => isOutward(i.name));
  if (outward) throw new ReturnError(400, `${outward.name}: ${NO_OUTWARD_RATE}`);
  const gate = await rateGate(client.id);
  const { made, waiting, wasWaiting } = await prisma.$transaction(async (tx) => {
    const wasWaiting = (await waitingCount(tx, client.id)) > 0;
    await tx.rateCard.updateMany({
      where: { client_id: client.id, media_id: { in: [...items.keys()] }, status: "PENDING", batch: null },
      data: { status: "REJECTED", decided_at: new Date(), decision_note: "Replaced by a newer rate." },
    });
    const made: number[] = [];
    let waiting = 0;
    for (const [media_id, i] of items) {
      const live = user.role === "ADMIN" || gate.goesLive(media_id, i.rate);
      if (!live) waiting += 1;
      const row = await tx.rateCard.create({
        data: {
          client_id: client.id, media_id, rate: i.rate, effective_from: dayOf(i.from), note: parsed.data.note || null, created_by: user.id,
          status: live ? "ACTIVE" : "PENDING",
          ...(!live ? {} : user.role === "ADMIN" ? { decided_by: user.id, decided_at: new Date() } : gate.standard(media_id) != null ? byStandard() : {}),
        },
      });
      made.push(row.id);
    }
    await resolveReturn(tx, { body: { return_id: back.id }, user }, "rate_card", made[0]!);
    return { made, waiting, wasWaiting };
  });
  if (waiting) await noticeCardWaiting(client, user, wasWaiting, `${user.name} corrected ${client.name}'s rate card and sent it again.`);
  return res.status(201).json({ rates: made.length, waiting });
};

/** PATCH /api/rate-cards/:id — admin edits the figure, date or note. */
export const updateRateCard = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const found = await prisma.rateCard.findUnique({ where: { id } });
    if (!found) return res.status(404).json({ message: "Rate card entry not found." });
    const updated = await prisma.rateCard.update({
      where: { id },
      data: {
        ...(parsed.data.rate !== undefined ? { rate: parsed.data.rate } : {}),
        ...(parsed.data.effective_from
          ? { effective_from: dayOf(parsed.data.effective_from) }
          : {}),
        ...(parsed.data.note !== undefined ? { note: parsed.data.note || null } : {}),
      },
      include,
    });
    return res.json({ rate: out(updated) });
  } catch (err) {
    console.error("updateRateCard", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** DELETE /api/rate-cards/:id — admin. Lines already priced keep their rate. */
export const deleteRateCard = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const found = await prisma.rateCard.findUnique({ where: { id } });
    if (!found) return res.status(404).json({ message: "Rate card entry not found." });
    await prisma.rateCard.delete({ where: { id } });
    return res.json({ ok: true });
  } catch (err) {
    console.error("deleteRateCard", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/rate-cards/:id/approve — the admin may change the figure first. */
export const approveRateCard = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: "Invalid input" });
    const claimed = await prisma.rateCard.updateMany({
      // Rows of an uploaded card are decided together (approveRateBatch).
      where: { id, status: "PENDING", batch: null },
      data: {
        status: "ACTIVE",
        decided_by: req.user!.id,
        decided_at: new Date(),
        decision_note: parsed.data.note || null,
        ...(parsed.data.rate ? { rate: parsed.data.rate } : {}),
      },
    });
    if (claimed.count === 0)
      return res.status(409).json({ message: "This rate is no longer waiting." });
    const r = await prisma.rateCard.findUniqueOrThrow({ where: { id }, include });
    if (r.created_by) {
      await notifyUser(
        r.created_by,
        `Rate approved: ${r.media.name}`,
        `Your rate for ${r.media.name} at ${r.client.name} was approved: ₹${Number(r.rate)} from ${out(r).effective_from}.`,
        "success",
        null,
        `rates/card/${encodeURIComponent(r.client.name)}`,
      ).catch(() => {});
    }
    return res.json({ rate: out(r) });
  } catch (err) {
    console.error("approveRateCard", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/rate-cards/:id/reject {note, send_back?} — a note is required. */
export const rejectRateCard = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
    if (note.length < 3) return res.status(400).json({ message: "Say why the rate is rejected." });
    const { count, back } = await refuseRates({ id, status: "PENDING", batch: null }, req.user!.id, note, sendsBack(req));
    if (count === 0)
      return res.status(409).json({ message: "This rate is no longer waiting." });
    const r = await prisma.rateCard.findUniqueOrThrow({ where: { id }, include });
    for (const b of back) await tellSentBack(b, req.user!, `rate of ${r.media.name} for ${r.client.name}`);
    if (!back.length && r.created_by) {
      await notifyUser(
        r.created_by,
        `Rate rejected: ${r.media.name}`,
        `Your rate for ${r.media.name} at ${r.client.name} was rejected. Reason: ${sentence(note)}`,
        "warning",
        null,
        `rates/card/${encodeURIComponent(r.client.name)}`,
      ).catch(() => {});
    }
    return res.json({ rate: out(r) });
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("rejectRateCard", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// --- Excel -----------------------------------------------------------------

const HEADERS = ["Client", "Line item", "Rate", "Effective from"];
const EXAMPLE = "Example:";

function sendBook(res: Response, rows: (string | number)[][], filename: string, filter = false) {
  const wb = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet(rows);
  sheet["!cols"] = rows[0]!.map((_, i) => ({ wch: i < 2 ? 36 : 14 }));
  // Filter arrows on the headings, so the list can be sorted A to Z in Excel.
  if (filter) sheet["!autofilter"] = { ref: sheet["!ref"]! };
  xlsx.utils.book_append_sheet(wb, sheet, "Rate Card");
  res.setHeader("Content-Disposition", `attachment; filename=${filename}`);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  return res.send(writeBook(wb));
}

/**
 * The bulk sheet: headings and one example row (skipped on upload), with drop-downs for the client
 * and the line item, read from a hidden Lists sheet as in the bulk order template.
 */
function bulkTemplate(clients: string[], items: string[]): Buffer {
  const wb = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([HEADERS, [`${EXAMPLE} Client name`, "Line item name", 12.5, todayIST()]]);
  sheet["!cols"] = [{ wch: 36 }, { wch: 36 }, { wch: 14 }, { wch: 14 }];
  xlsx.utils.book_append_sheet(wb, sheet, "Rate Card");
  const lists = [["Clients", ...clients], ["Line items", ...items]];
  const longest = Math.max(...lists.map((l) => l.length));
  const grid = Array.from({ length: longest }, (_, i) => lists.map((l) => l[i] ?? ""));
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(grid), "Lists");
  wb.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 1 }] };
  const checks = [
    { col: "A", names: clients, what: "client" },
    { col: "B", names: items, what: "line item" },
  ]
    .filter((c) => c.names.length)
    .map((c) => ({ sqref: `${c.col}2:${c.col}5001`, source: `Lists!$${c.col}$2:$${c.col}$${c.names.length + 1}`, what: c.what }));
  return withListChecks(writeBook(wb), "xl/worksheets/sheet1.xml", checks, "that client's rates");
}

const NO_OUTWARD_RATE = "It is given out from stock and cannot be put on a CSM's order, so it takes no rate.";
const CLIENT_HEADERS = ["Client", "Line item", "Current rate", "New rate", "Effective from"];

/**
 * Every line item a card can hold: those this client orders most, then everyone, then A to Z, each
 * with how many order lines have it.
 */
async function mediaByUse(clientName: string, role: string) {
  const [media, own, all] = await Promise.all([
    prisma.media.findMany({ where: { is_active: true, rate_varies: false, AND: [pickableMedia(role)] }, select: { name: true } }),
    prisma.orderItem.groupBy({
      by: ["media"],
      where: { order: { client_name: { equals: clientName, mode: "insensitive" } } },
      _count: { _all: true },
    }),
    prisma.orderItem.groupBy({ by: ["media"], _count: { _all: true } }),
  ]);
  const tally = (rows: { media: string; _count: { _all: number } }[]) => {
    const uses = new Map<string, number>();
    for (const r of rows) {
      const key = r.media.trim().toLowerCase();
      uses.set(key, (uses.get(key) ?? 0) + r._count._all);
    }
    return (name: string) => uses.get(name.trim().toLowerCase()) ?? 0;
  };
  const [byClient, byAll] = [tally(own), tally(all)];
  return media
    .map((m) => ({ name: m.name, client: byClient(m.name), all: byAll(m.name) }))
    .sort((a, b) => b.client - a.client || b.all - a.all || alphabetical(a.name, b.name));
}
const alphabetical = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

/** How many line items the "used most" group of the pick-list holds. */
const MOST_USED = 20;

/**
 * GET /api/rate-cards/line-items?client= — the pick-list for a new rate (owner, 2026-12-29): what
 * this client bought before, then what all orders use most, then the rest A to Z.
 */
export const rateCardLineItems = async (req: Request, res: Response) => {
  try {
    const name = typeof req.query.client === "string" ? req.query.client.trim() : "";
    const client = name && (await prisma.client.findFirst({
      where: { ...rateCardClientWhere(req.user!), name: { equals: name, mode: "insensitive" } },
      select: { name: true },
    }));
    if (!client) return res.status(403).json({ message: `${name || "This client"}'s rate card is managed by its CSM or the admin.` });
    const items = await mediaByUse(client.name, req.user!.role);
    const bought = items.filter((m) => m.client);
    const most = items.filter((m) => !m.client && m.all).slice(0, MOST_USED);
    const shown = new Set([...bought, ...most]);
    const names = (xs: typeof items) => xs.map((m) => m.name);
    return res.json({ bought: names(bought), most: names(most), rest: names(items.filter((m) => !shown.has(m))).sort(alphabetical) });
  } catch (err) {
    console.error("rateCardLineItems", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/rate-cards/template[?client=] — with a client, every line item with the client's rate
 * today beside an empty New rate, the most used first; a New rate left blank changes nothing.
 * Without one, the bulk sheet, whose drop-downs hold the clients this user may upload for.
 */
export const rateCardTemplate = async (req: Request, res: Response) => {
  try {
    const name = typeof req.query.client === "string" ? req.query.client.trim() : "";
    if (!name) {
      const [clients, items] = await Promise.all([
        prisma.client.findMany({ where: rateCardClientWhere(req.user!), select: { name: true }, orderBy: { name: "asc" } }),
        prisma.media.findMany({ where: { is_active: true, rate_varies: false, AND: [pickableMedia(req.user!.role)] }, select: { name: true }, orderBy: { name: "asc" } }),
      ]);
      res.setHeader("Content-Disposition", "attachment; filename=Rate_Card_Template.xlsx");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      return res.send(bulkTemplate(clients.map((c) => c.name), items.map((m) => m.name)));
    }
    const client = await prisma.client.findFirst({
      where: { ...rateCardClientWhere(req.user!), name: { equals: name, mode: "insensitive" } },
      select: { name: true },
    });
    if (!client)
      return res
        .status(403)
        .json({ message: `${name}'s rate card is managed by its CSM or the admin.` });
    const [items, rates] = await Promise.all([mediaByUse(client.name, req.user!.role), cardRatesFor(client.name)]);
    const rows = items.map((m) => [client.name, m.name, rates.get(m.name.toLowerCase())?.rate ?? "", "", ""]);
    const safe = client.name.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40);
    return sendBook(res, [CLIENT_HEADERS, ...rows], `Rate_Card_Template_${safe}.xlsx`, true);
  } catch (err) {
    console.error("rateCardTemplate", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/rate-cards/export?client= — the rates in force today, for one client or for every
 * client this user manages. The file goes back in through the upload as it is.
 */
export const exportRateCards = async (req: Request, res: Response) => {
  try {
    const client = typeof req.query.client === "string" ? req.query.client.trim() : "";
    const scope = rateCardClientWhere(req.user!);
    if (client) {
      const allowed = await prisma.client.count({
        where: { ...scope, name: { equals: client, mode: "insensitive" } },
      });
      if (!allowed)
        return res
          .status(403)
          .json({ message: `${client}'s rate card is managed by its CSM or the admin.` });
    }
    const ids = await inForceIds();
    const rows = await prisma.rateCard.findMany({
      where: {
        id: { in: [...ids] },
        client: { ...scope, ...(client ? { name: { equals: client, mode: "insensitive" } } : {}) },
      },
      include,
      orderBy: [{ client: { name: "asc" } }, { media: { name: "asc" } }],
    });
    const body = rows.map((r) => [
      r.client.name,
      r.media.name,
      Number(r.rate),
      r.effective_from.toISOString().slice(0, 10),
    ]);
    // A client with no rates yet still gets its name in the sheet, ready to fill.
    if (client && body.length === 0) body.push([client, "", "", todayIST()]);
    const safe = client
      ? client.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40)
      : req.user!.role === "ADMIN"
        ? "All_Clients"
        : "My_Clients";
    return sendBook(res, [HEADERS, ...body], `Rate_Card_${safe}.xlsx`);
  } catch (err) {
    console.error("exportRateCards", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** An Excel date cell (serial number or text) as YYYY-MM-DD, or null when it can't be read. */
function cellDay(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return todayIST();
  if (typeof v === "number" && Number.isFinite(v)) {
    const ms = Math.round((v - 25569) * 86400 * 1000);
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return null;
}

/**
 * POST /api/rate-cards/import[?preview=1] — a rate card sheet. The line items listed are added to
 * each client's card or updated on it; the rest of the card stays (owner, 2026-12-27). A rate that
 * is already in force is left alone, and so is a row with a blank "New rate". With ?client= the
 * sheet may hold that client only. The admin's sheet goes live at once. A CSM may list only clients
 * they manage; what needs the admin waits, one batch per client (a newer upload takes the place of
 * the same line items still waiting). Nothing is applied while any row has a problem, except with
 * ?partial=1: then only the clients with a wrong row wait, and the others are applied (owner,
 * 2026-12-25).
 */
export const importRateCards = async (req: Request, res: Response) => {
  try {
    const buf = req.body;
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0)
      return res.status(400).json({ message: "No file received." });
    let rows: unknown[][];
    try {
      const wb = xlsx.read(buf, { type: "buffer", sheetRows: 10_000, cellFormula: false, cellHTML: false });
      const first = wb.Sheets[wb.SheetNames[0]!];
      rows = first
        ? (xlsx.utils.sheet_to_json(first, {
            header: 1,
            // Kept while reading, so the row numbers match the sheet's.
            blankrows: true,
            defval: "",
          }) as unknown[][])
        : [];
    } catch {
      return res
        .status(400)
        .json({ message: "Could not read that file. Upload the .xlsx rate card sheet." });
    }
    if (rows.filter((r) => r.some((v) => String(v ?? "").trim() !== "")).length > 5001) return res.status(400).json({ message: "Up to 5,000 rows at a time." });
    const head = (rows[0] ?? []).map((h) => String(h).trim().toLowerCase());
    const col = (names: string[]) => head.findIndex((h) => names.includes(h));
    const cClient = col(["client", "client name"]);
    const cMedia = col(["line item", "line items", "media", "item"]);
    const cNew = col(["new rate"]);
    const cRate = cNew >= 0 ? cNew : col(["rate", "rate (₹)"]);
    const cFrom = col(["effective from", "from", "date"]);
    if (cClient < 0 || cMedia < 0 || cRate < 0) {
      return res
        .status(400)
        .json({ message: "The first row must have the headings Client, Line item and Rate." });
    }
    const only = typeof req.query.client === "string" ? req.query.client.trim() : "";
    if (only) {
      const other = rows
        .slice(1)
        .map((r) => String(r[cClient] ?? "").trim())
        .find((n) => n && n.toLowerCase() !== only.toLowerCase() && !n.toLowerCase().startsWith(EXAMPLE.toLowerCase()));
      if (other)
        return res.status(400).json({
          message: `This sheet has rates for ${other}, but ${only} is picked. Pick the right client, or use Bulk upload.`,
        });
    }
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";
    const [clients, mine, media] = await Promise.all([
      prisma.client.findMany({ select: { id: true, name: true } }),
      prisma.client.findMany({ where: rateCardClientWhere(user), select: { id: true } }),
      prisma.media.findMany({ where: { is_active: true }, select: { id: true, name: true, rate_varies: true } }),
    ]);
    const clientBy = new Map(clients.map((c) => [c.name.toLowerCase(), c]));
    const mayUse = new Set(mine.map((c) => c.id));
    const mediaBy = new Map(media.map((m) => [m.name.toLowerCase(), m]));
    const isOutward = hidesOutward(user.role) ? await outwardNames() : () => false;

    const good: {
      row: number;
      client_id: number;
      media_id: number;
      rate: number;
      from: string;
      client: string;
      media: string;
    }[] = [];
    const errors: RowProblem[] = [];
    /** Rows left off the card because the rate varies by job, or the item is given out from stock. */
    const skipped: { row: number; message: string }[] = [];
    const seen = new Map<string, number>();
    // Uploaded with ?drafts=1, a client with a name not in the Master Library waits whole as a draft.
    const toDrafts = req.query.drafts === "1";
    const rowsOf = new Map<string, unknown[][]>();
    const gaps = new Map<string, MasterName[]>();
    rows.slice(1).forEach((r, i) => {
      const row = i + 2;
      const cName = String(r[cClient] ?? "").trim();
      const mName = String(r[cMedia] ?? "").trim();
      const noRate = !String(r[cRate] ?? "").trim();
      if (noRate && ((!cName && !mName) || cNew >= 0)) return;
      const wrong = (message: string, col?: number) => void errors.push({ row, message, client: cName, ...(col !== undefined && col >= 0 ? { col } : {}) });
      if (cName.toLowerCase().startsWith(EXAMPLE.toLowerCase())) return;
      const c = clientBy.get(cName.toLowerCase());
      const m = mediaBy.get(mName.toLowerCase());
      const rate = Number(String(r[cRate] ?? "").replace(/[₹,\s]/g, ""));
      const from = cFrom >= 0 ? cellDay(r[cFrom]) : todayIST();
      if (toDrafts && cName && mName && (!c || mayUse.has(c.id))) {
        const key = cName.toLowerCase();
        rowsOf.set(key, [...(rowsOf.get(key) ?? []), r]);
        const missing: MasterName[] = [...(c ? [] : [{ kind: "CLIENT" as const, name: cName }]), ...(m ? [] : [{ kind: "MEDIA" as const, name: mName }])];
        if (missing.length) {
          gaps.set(key, [...(gaps.get(key) ?? []), ...missing]);
          if (!(rate > 0)) wrong("Rate must be a number more than zero.", cRate);
          if (!from) wrong("Effective from must be a date like 2026-11-22.", cFrom);
          return;
        }
      }
      if (!cName) return wrong("Missing Client.", cClient);
      if (!mName) return wrong("Missing Line item.", cMedia);
      if (!c) return wrong(`Client "${cName}" is not in the Master Library.`, cClient);
      if (!mayUse.has(c.id)) return wrong(`${c.name}'s rate card is managed by its CSM or the admin.`, cClient);
      if (!m) return wrong(`Line item "${mName}" is not in the Master Library.`, cMedia);
      // Left out, not wrong: a card made before the rule may still list it.
      if (isOutward(m.name)) return void skipped.push({ row, message: `${m.name}: ${NO_OUTWARD_RATE}` });
      if (m.rate_varies) return void skipped.push({ row, message: `${m.name}: ${VARIES}` });
      if (!(rate > 0)) wrong("Rate must be a number more than zero.", cRate);
      if (!from) wrong("Effective from must be a date like 2026-11-22.", cFrom);
      if (!(rate > 0) || !from) return;
      const key = `${c.id}:${m.id}`;
      const earlier = seen.get(key);
      if (earlier)
        return wrong(`${m.name} for ${c.name} is already on row ${earlier}.`, cMedia);
      seen.set(key, row);
      good.push({
        row,
        client_id: c.id,
        media_id: m.id,
        rate: Number(rate.toFixed(2)),
        from,
        client: c.name,
        media: m.name,
      });
    });

    // A rate already in force today is no change.
    const current = await liveRates([...new Set(good.map((g) => g.client_id))]);
    const changed = good.filter((g) => {
      const now = current.get(`${g.client_id}:${g.media_id}`)?.rate;
      return now === undefined || g.from > todayIST() || Math.abs(now - g.rate) >= 0.005;
    });
    const unchanged = good.length - changed.length;
    good.splice(0, good.length, ...changed);

    // One client's wrong rows hold back that client only, when the page asks for it.
    const partial = req.query.partial === "1";
    const { blocked, blocksAll } = blockedClients(errors);
    if (partial) {
      const clear = (name: string) => !blocksAll && !blocked.has(name.toLowerCase());
      good.splice(0, good.length, ...good.filter((g) => clear(g.client)));
      for (const key of [...gaps.keys()]) if (!clear(key)) gaps.delete(key);
      skipped.splice(0, skipped.length, ...skipped.filter((s) => clear(String(rows[s.row - 1]?.[cClient] ?? "").trim())));
    }

    // Per client: how many rates, and how many of them update one the card already has.
    const byClient = new Map<number, typeof good>();
    if (gaps.size) good.splice(0, good.length, ...good.filter((g) => !gaps.has(g.client.toLowerCase())));
    const held = [...gaps].map(([key, names]) => ({
      client: String(rowsOf.get(key)![0]![cClient]).trim(),
      rows: rowsOf.get(key)!.length,
      missing: missingFrom(emptyLookup(), names),
    }));
    for (const g of good) byClient.set(g.client_id, [...(byClient.get(g.client_id) ?? []), g]);
    // The rows the admin has to approve: those below the standard.
    const waits = new Set<number>();
    const gates = new Map<number, Awaited<ReturnType<typeof rateGate>>>();
    if (!isAdmin) {
      for (const [id, list] of byClient) {
        const gate = await rateGate(id);
        gates.set(id, gate);
        for (const g of list) if (!gate.goesLive(g.media_id, g.rate)) waits.add(g.row);
      }
    }
    const summary = [...byClient.entries()].map(([id, list]) => ({
      client: list[0]!.client,
      rows: list.length,
      replaces: list.filter((g) => current.has(`${id}:${g.media_id}`)).length,
      waits: list.filter((g) => waits.has(g.row)).length,
    }));

    const preview = req.query.preview === "1" || req.query.preview === "true";
    if (!preview && errors.length > 0 && (!partial || (good.length === 0 && !gaps.size))) {
      return res
        .status(400)
        .json({
          message: "Fix the rows with problems first. Nothing was changed.",
          errors: errors.slice(0, 200),
          error_count: errors.length,
        });
    }
    if (!preview && good.length === 0 && !held.length)
      return res.status(400).json({
        message: unchanged ? "Every rate in the sheet is already on the card." : "The sheet has no rates.",
      });

    let added = 0;
    let replaced = 0;
    const drafts: number[] = [];
    if (!preview) {
      for (const key of gaps.keys()) {
        const payload = { source: "rates" as const, client_col: cClient, media_col: cMedia, rows: [rows[0]!, ...rowsOf.get(key)!] };
        const d = await addDraft({ kind: "RATE_CARD", payload, owner_id: user.id, owner_role: user.role, auto_create: req.query.auto !== "0", file_name: typeof req.query.name === "string" ? req.query.name : null });
        drafts.push(d.id);
      }
    }
    if (!preview && good.length > 0) {
      await prisma.$transaction(
        async (tx) => {
          for (const [clientId, list] of byClient) {
            const batch = randomUUID();
            // Only what passed changes now; the rest waits for the admin.
            const passed = list.filter((g) => !waits.has(g.row));
            replaced += await supersede(tx, clientId, passed.map((g) => ({ media_id: g.media_id, from: dayOf(g.from) })));
            if (!isAdmin) {
              // These rates take the place of ones still waiting for the same line items.
              await tx.rateCard.updateMany({
                where: { client_id: clientId, status: "PENDING", media_id: { in: list.map((g) => g.media_id) } },
                data: {
                  status: "REJECTED",
                  decided_at: new Date(),
                  decision_note: "Replaced by a newer upload.",
                },
              });
            }
            await tx.rateCard.createMany({
              data: list.map((g) => ({
                client_id: g.client_id,
                media_id: g.media_id,
                rate: g.rate,
                effective_from: dayOf(g.from),
                status: waits.has(g.row) ? ("PENDING" as const) : ("ACTIVE" as const),
                created_by: user.id,
                ...(isAdmin ? { decided_by: user.id, decided_at: new Date() } : waits.has(g.row) || gates.get(clientId)?.standard(g.media_id) == null ? {} : byStandard()),
                note: isAdmin
                  ? "Uploaded"
                  : `Uploaded by ${user.name}`,
                batch,
              })),
            });
            added += list.length;
          }
        },
        { timeout: 120000 },
      );
      if (!isAdmin) {
        const asks = summary.filter((s) => s.waits > 0);
        const names = (asks.length ? asks : summary)
          .map((s) => `${s.client} (${asks.length ? `${s.waits} of ${s.rows}` : s.rows} rates)`)
          .join(", ");
        if (asks.length)
          await notifyApprovers({
            kinds: ["RATE_CARD"],
            parties: [user.id],
            title: "Rates uploaded",
            body: `${user.name} uploaded rates. To approve: ${names}.`,
            tone: "info",
            adminLink: asks.length === 1 ? `rates/waiting/${encodeURIComponent(asks[0]!.client)}` : "rates/waiting",
          }).catch(() => {});
        else
          await notifyRole(
            "ADMIN",
            "Rate card changed",
            `${user.name} uploaded rates for ${names}. None is below the allowed rate, so they are live.`,
            "info",
            null,
            "rates/card",
          ).catch(() => {});
      }
    }
    return res.json({
      applied: !preview,
      held,
      drafts,
      waiting: !preview && waits.size > 0,
      wait_count: waits.size,
      skipped: skipped.slice(0, 200),
      rows: good
        .slice(0, 300)
        .map(({ row, client, media, rate, from }) => ({
          row,
          client,
          media,
          rate,
          effective_from: from,
        })),
      row_count: good.length,
      unchanged,
      clients: summary,
      errors: errors.slice(0, 200),
      error_count: errors.length,
      wrong_rows: new Set(errors.map((e) => e.row)).size,
      blocked_clients: [...blocked.values()],
      blocks_all: blocksAll,
      header_row: 1,
      client_col: cClient,
      added,
      replaced,
    });
  } catch (err) {
    console.error("importRateCards", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/rate-cards/batches/:batch/approve — a CSM's uploaded rates join the client's card. */
export const approveRateBatch = async (req: Request, res: Response) => {
  try {
    const batch = String(req.params.batch);
    const admin = req.user!;
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.rateCard.findMany({
        where: { batch, status: "PENDING" },
        select: { client_id: true, created_by: true, media_id: true, effective_from: true },
      });
      if (rows.length === 0) return null;
      const clientId = rows[0]!.client_id;
      const replaced = await supersede(tx, clientId, rows.map((r) => ({ media_id: r.media_id, from: r.effective_from })));
      const live = await tx.rateCard.updateMany({
        where: { batch, status: "PENDING" },
        data: { status: "ACTIVE", decided_by: admin.id, decided_at: new Date() },
      });
      return { clientId, creator: rows[0]!.created_by, count: live.count, replaced };
    });
    if (!result) return res.status(409).json({ message: "This upload is no longer waiting." });
    const client = await prisma.client.findUnique({
      where: { id: result.clientId },
      select: { name: true },
    });
    if (result.creator) {
      await notifyUser(
        result.creator,
        `Rate card approved: ${client?.name ?? "client"}`,
        `The rate card you uploaded for ${client?.name ?? "the client"} (${result.count} rate${result.count === 1 ? "" : "s"}) is now live.`,
        "success",
        null,
        client ? `rates/card/${encodeURIComponent(client.name)}` : "rates/card",
      ).catch(() => {});
    }
    return res.json({ ok: true, rates: result.count, replaced: result.replaced });
  } catch (err) {
    console.error("approveRateBatch", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/rate-cards/batches/:batch/reject {note, send_back?} — the old card stays. */
export const rejectRateBatch = async (req: Request, res: Response) => {
  try {
    const batch = String(req.params.batch);
    const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
    if (note.length < 3)
      return res.status(400).json({ message: "Say why the upload is rejected." });
    const first = await prisma.rateCard.findFirst({
      where: { batch, status: "PENDING" },
      select: { created_by: true, client: { select: { name: true } } },
    });
    const r = await refuseRates({ batch, status: "PENDING" }, req.user!.id, note, sendsBack(req));
    if (r.count === 0 || !first)
      return res.status(409).json({ message: "This upload is no longer waiting." });
    for (const b of r.back) await tellSentBack(b, req.user!, `rate card of ${first.client.name}`);
    if (!r.back.length && first.created_by) {
      await notifyUser(
        first.created_by,
        `Rate card rejected: ${first.client.name}`,
        `The rate card you uploaded for ${first.client.name} was rejected, so the old one stays. Reason: ${sentence(note)}`,
        "warning",
        null,
        `rates/card/${encodeURIComponent(first.client.name)}`,
      ).catch(() => {});
    }
    return res.json({ ok: true, rates: r.count });
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("rejectRateBatch", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// --- One approval per client card (owner, 2026-12-20) ------------------------

const cardFail = (res: Response, err: unknown, where: string) => {
  if (returnFailed(res, err)) return;
  if (err instanceof CardError) return res.status(err.status).json({ message: err.message });
  console.error(where, err);
  return res.status(500).json({ message: "Internal server error" });
};

/** GET /api/rate-cards/waiting — one item per client card waiting; a CSM sees their clients'. */
export const listWaitingCards = async (req: Request, res: Response) => {
  try {
    return res.json({ cards: await waitingCards(rateCardClientWhere(req.user!)) });
  } catch (err) {
    return cardFail(res, err, "listWaitingCards");
  }
};

const approveCardSchema = z.object({
  leave_out: z.array(z.number().int().positive()).max(5000).optional(),
  rates: z
    .array(
      z.object({
        id: z.number().int().positive(),
        rate: z.coerce.number().positive().max(10_000_000),
      }),
    )
    .max(5000)
    .optional(),
  note: z.string().trim().max(500).optional().nullable(),
});

/** POST /api/rate-cards/clients/:clientId/approve — the whole card, less any rate left out. */
export const approveCard = async (req: Request, res: Response) => {
  try {
    const clientId = Number(req.params.clientId);
    if (!Number.isInteger(clientId)) return res.status(400).json({ message: "Pick the client." });
    const parsed = approveCardSchema.safeParse(req.body ?? {});
    if (!parsed.success)
      return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const r = await approveClientCard(clientId, req.user!, {
      leaveOut: parsed.data.leave_out,
      rates: parsed.data.rates,
      note: parsed.data.note,
    });
    // Lines held for a rate this card now allows need no second approval.
    await settleHeldByCard(clientId, req.user!).catch((err) => console.error("settleHeldByCard", err));
    return res.json({ approved: r.approved, left_out: r.left_out, changed: r.changed });
  } catch (err) {
    return cardFail(res, err, "approveCard");
  }
};

/** POST /api/rate-cards/clients/:clientId/reject — everything waiting for the client; a note is required. */
export const rejectCard = async (req: Request, res: Response) => {
  try {
    const clientId = Number(req.params.clientId);
    const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
    if (!Number.isInteger(clientId)) return res.status(400).json({ message: "Pick the client." });
    if (note.length < 3) return res.status(400).json({ message: "Say why the card is rejected." });
    return res.json(await rejectClientCard(clientId, req.user!, note, sendsBack(req)));
  } catch (err) {
    return cardFail(res, err, "rejectCard");
  }
};

/** GET /api/rate-cards/changes?days=7 — CSMs' rate changes that went live without approval. */
export const listLiveChanges = async (req: Request, res: Response) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    return res.json({ changes: await liveChanges(since) });
  } catch (err) {
    return cardFail(res, err, "listLiveChanges");
  }
};

/** POST /api/rate-cards/:id/undo — the admin undoes a CSM's live change. */
export const undoChange = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Pick the change." });
    const r = await undoLiveChange(id, req.user!);
    return res.json({
      rate: out(await prisma.rateCard.findUniqueOrThrow({ where: { id: r.id }, include })),
    });
  } catch (err) {
    return cardFail(res, err, "undoChange");
  }
};
