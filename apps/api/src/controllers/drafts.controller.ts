import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { lineMoney, perPieceNames } from "../utils/line-money";
import { checkMasterNames } from "../utils/lookups";
import { outwardProblem } from "../utils/outward";
import { csmMayOpen } from "../utils/client-owner";
import { bulkOrderSchema, createOrderSchema, transportAskSchema } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { addDraft, createFromDraft, refreshDrafts, withName, type DraftPayload, type Gap } from "../services/upload-drafts";

/** Drafts of uploads that wait for the admin to approve a name (owner, 2026-12-22). */

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};

const include = { owner: { select: { id: true, name: true } }, order: { select: { id: true, order_no: true } } } satisfies Prisma.UploadDraftInclude;
type Row = Prisma.UploadDraftGetPayload<{ include: typeof include }>;

const out = ({ payload, original, missing, creating_at, owner_role, ...d }: Row, byPiece: (name: string) => boolean, full = false) => {
  const p = payload as unknown as DraftPayload;
  const stores = p.source === "rates" ? [] : [...(p.order.stores as { store_name?: string; location: string; items: any[] }[])];
  // The sheet's transportation stands beside its lines until the order is made.
  const trip = p.source === "rates" ? null : (p.order.transport as { km: number; rate: number } | null | undefined);
  if (trip && stores[0]) stores[0] = { ...stores[0], items: [...stores[0].items, { media: "Transportation", width_inches: 0, height_inches: 0, qty: trip.km, rate: trip.rate, is_transport: true }] };
  const items = stores.flatMap((s) => s.items);
  return {
    ...d,
    missing: missing as unknown as Gap[],
    counts:
      p.source === "rates"
        ? { rates: p.rows.length - 1 }
        : {
            stores: stores.length,
            items: items.length,
            amount: Math.round(items.reduce((n, i) => n + lineMoney({ width: Number(i.width_inches) || 0, height: Number(i.height_inches) || 0, qty: Number(i.qty), rate: Number(i.rate), per_piece: !!i.is_transport || byPiece(String(i.media ?? "")) }).amount, 0) * 100) / 100,
          },
    ...(full && { stores, rates: p.source === "rates" ? p.rows : undefined }),
  };
};

/** A CSM's own drafts; the admin's own and everyone else's. */
const mine = (req: Request): Prisma.UploadDraftWhereInput => (req.user!.role === "ADMIN" ? {} : { owner_id: req.user!.id });

async function openDraft(req: Request) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "Invalid id.");
  const d = await prisma.uploadDraft.findFirst({ where: { AND: [mine(req), { id }] }, include });
  if (!d) throw new HttpError(404, "Draft not found.");
  return d;
}

/** GET /api/drafts?view=open|done */
export const listDrafts = async (req: Request, res: Response) => {
  try {
    const done = req.query.view === "done";
    const by = (d: boolean): Prisma.UploadDraftWhereInput => ({ AND: [mine(req), { status: { in: d ? ["CREATED", "CANCELLED"] : ["WAITING", "NEEDS_FIX", "READY"] } }] });
    const byPiece = await perPieceNames();
    const [rows, open, closed] = await Promise.all([
      prisma.uploadDraft.findMany({ where: by(done), include, orderBy: { updated_at: "desc" }, take: 300 }),
      prisma.uploadDraft.count({ where: by(false) }),
      prisma.uploadDraft.count({ where: by(true) }),
    ]);
    return res.json({ drafts: rows.map((r) => out(r, byPiece)), counts: { open, done: closed } });
  } catch (err) {
    return fail(res, err, "listDrafts");
  }
};

/** GET /api/drafts/:id: with its stores and lines, or its rates. */
export const getDraft = async (req: Request, res: Response) => {
  try {
    return res.json({ draft: out(await openDraft(req), await perPieceNames(), true) });
  } catch (err) {
    return fail(res, err, "getDraft");
  }
};

const createBody = z.object({
  /** The clients held back by an order sheet, one order each. */
  orders: z.array(bulkOrderSchema).min(1).max(200).optional(),
  /** Or the New Order form, as it would be saved. */
  form: createOrderSchema.optional(),
  auto_create: z.boolean().default(true),
  file_name: z.string().max(200).nullish(),
});

/** POST /api/drafts */
export const createDrafts = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const b = createBody.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(b.error) });
    const { orders = [], form, auto_create, file_name } = b.data;
    if (!orders.length && !form) throw new HttpError(400, "There is nothing to save.");
    if (user.role === "ADMIN" && orders.some((o) => !o.csm_user_id)) throw new HttpError(400, "Pick a CSM for every order.");
    // A client that is already another CSM's is refused now, not after the approval.
    if (user.role === "CSM") {
      const names = [...orders.map((o) => o.client_name), ...(form ? [form.client_name] : [])];
      const { missing, spell } = await checkMasterNames(prisma, names.map((name) => ({ kind: "CLIENT" as const, name })));
      for (const n of names.filter((x) => !missing.some((m) => m.name.toLowerCase() === x.trim().toLowerCase()))) {
        const problem = form ? null : await csmMayOpen(prisma, spell("CLIENT", n), user.id, "you");
        if (problem) throw new HttpError(403, problem);
      }
    }
    const payloads: DraftPayload[] = [
      ...orders.map((order) => ({ source: "sheet" as const, order })),
      // As typed, so saving it later reads the same words again.
      ...(form ? [{ source: "form" as const, order: req.body.form }] : []),
    ];
    const ids: number[] = [];
    for (const payload of payloads) ids.push((await addDraft({ kind: "ORDER", payload, owner_id: user.id, owner_role: user.role, auto_create, file_name })).id);
    const rows = await prisma.uploadDraft.findMany({ where: { id: { in: ids } }, include, orderBy: { id: "asc" } });
    const byPiece = await perPieceNames();
    return res.status(201).json({ drafts: rows.map((r) => out(r, byPiece)) });
  } catch (err) {
    return fail(res, err, "createDrafts");
  }
};

const changeBody = z.object({
  auto_create: z.boolean().optional(),
  /** Another name from the Master Library in place of one that is not in it. */
  replace: z.object({ kind: z.enum(["CLIENT", "LOCATION", "MEDIA"]), from: z.string().min(1).max(200), to: z.string().trim().min(1).max(200) }).optional(),
});

/** PATCH /api/drafts/:id */
export const changeDraft = async (req: Request, res: Response) => {
  try {
    const b = changeBody.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(b.error) });
    const d = await openDraft(req);
    if (d.status === "CREATED" || d.status === "CANCELLED") throw new HttpError(409, "This draft is already closed.");
    let payload = d.payload as unknown as DraftPayload;
    const { replace, auto_create } = b.data;
    if (replace) {
      const { missing, spell } = await checkMasterNames(prisma, [{ kind: replace.kind, name: replace.to }]);
      if (missing.length) throw new HttpError(400, `"${replace.to}" is not in the Master Library. Pick one from the list.`);
      const outward = replace.kind === "MEDIA" ? await outwardProblem(req.user!.role, [replace.to]) : null;
      if (outward) throw new HttpError(400, outward);
      payload = withName(payload, replace.kind, replace.from, spell(replace.kind, replace.to));
    }
    const { count } = await prisma.uploadDraft.updateMany({
      where: { id: d.id, status: d.status, creating_at: null },
      // Looked at again below, so a change that clears the last name creates the order.
      data: { payload: payload as unknown as Prisma.InputJsonValue, ...(replace && { status: "WAITING", problem: null }), ...(auto_create !== undefined && { auto_create }) },
    });
    if (!count) throw new HttpError(409, "This draft just changed. Open it again.");
    if (replace) await refreshDrafts({ id: d.id });
    return res.json({ draft: out(await openDraft(req), await perPieceNames()) });
  } catch (err) {
    return fail(res, err, "changeDraft");
  }
};

/** POST /api/drafts/:id/create */
export const createDraftNow = async (req: Request, res: Response) => {
  try {
    const d = await openDraft(req);
    const reason = typeof req.body?.low_rate_reason === "string" ? req.body.low_rate_reason.trim().slice(0, 500) : "";
    // Its location was approved as Out of Base City only later, so the sheet had no transportation.
    const transport = req.body?.transport ? transportAskSchema.safeParse(req.body.transport) : null;
    if (transport && !transport.success) throw new HttpError(400, "Enter the kilometres and the transportation rate.");
    const made = await createFromDraft(d.id, reason || undefined, transport?.data);
    if (made.status >= 300) return res.status(made.status).json(made.body);
    return res.status(201).json({ draft: out(await openDraft(req), await perPieceNames()) });
  } catch (err) {
    return fail(res, err, "createDraftNow");
  }
};

/** DELETE /api/drafts/:id: kept in the list as cancelled. */
export const cancelDraft = async (req: Request, res: Response) => {
  try {
    const d = await openDraft(req);
    const { count } = await prisma.uploadDraft.updateMany({
      where: { id: d.id, status: { in: ["WAITING", "NEEDS_FIX", "READY"] }, creating_at: null },
      data: { status: "CANCELLED" },
    });
    if (!count) throw new HttpError(409, "This draft is already closed.");
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "cancelDraft");
  }
};
