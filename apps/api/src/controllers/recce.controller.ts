/**
 * Recces (store surveys), owner 2026-12-12. Pasters fill them in and submit; the server makes
 * the PDF and PPT (services/recce/job.ts). The Admin and the client's CSM see them, link them
 * to orders and export several at once. Rules in utils/recce.ts.
 */
import { clientCsms, csmIn } from "../utils/client-owner";
import { clientsByShortName } from "../utils/client-short-names";
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { getSetting, setSetting } from "../utils/app-settings";
import { csmMayOpen } from "../utils/client-owner";
import {
  AWAITS_ORDER,
  CLOSE_REASONS,
  FILE_MIME,
  MAX_EXPORT,
  MAX_EXPORT_PDF,
  MAX_WORKS,
  ddmmyyyy,
  deleteRecce,
  deleteShots,
  jpegSize,
  missingForSubmit,
  nextRecceNo,
  putShotBytes,
  readShot,
  recceOfCsm,
  recceScope,
  reportBaseName,
  sftOf,
  clientLabel,
} from "../utils/recce";
import { ReportUnavailable, afterSubmit, clearsAt, reportFile } from "../services/recce/job";
import { lowerKey, nameKey, properName } from "../utils/master-names";
import { pickableMedia } from "../utils/outward";
import { notifyNameRequested, notifyUser } from "../services/notifications.service";
import { MAX_TASK_ROWS, readTasks, tasksTemplate } from "../services/recce/tasks-excel";
import { quotableClients } from "../utils/quotation";
import { mergedPdf, mergedPptx, recceWorkbook } from "../services/recce/export";
import { AddressLookupOff, findAddress, placeDetails, searchPlaces } from "../services/recce/geocode";
import { contentDisposition } from "../utils/payment-files";
import { readShareToken, shareToken } from "../utils/recce-share";
import { APP_URL } from "../utils/config";
import { dayKey, parseDay, todayIST } from "../utils/work-allocation";
import { isLink } from "../utils/links";

/** Drafts one paster may have open at a time. */
const MAX_DRAFTS = 10;

export const actor = (req: Request) => ({ id: req.user!.id, role: req.user!.role });
export const idOf = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
export const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
export const serverError = (res: Response, where: string, err: unknown) => {
  console.error(`[recce] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};

/** Who asked for the installation and who does it. */
export const INSTALL = {
  requester: { select: { id: true, name: true, phone: true } },
  members: { select: { user: { select: { id: true, name: true, phone: true } } }, orderBy: { user_id: "asc" as const } },
} satisfies Prisma.RecceInstallInclude;

export function installOf(i: Prisma.RecceInstallGetPayload<{ include: typeof INSTALL }> | null) {
  if (!i) return null;
  return {
    requested_by: i.requester,
    people: i.members.map((m) => m.user),
    due_date: i.due_date ? dayKey(i.due_date) : null,
    notes: i.notes,
    created_at: i.created_at,
    finished_at: i.finished_at,
  };
}

const DETAIL = {
  creator: { select: { id: true, name: true, phone: true } },
  assigner: { select: { id: true, name: true, phone: true } },
  client: { select: { id: true, name: true, short_name: true, ...clientCsms } },
  lead: { select: { id: true, lead_no: true, csm: { select: { id: true, name: true } } } },
  order: { select: { id: true, order_no: true } },
  works: { orderBy: { seq: "asc" as const }, include: { installer: { select: { name: true } } } },
  shots: { select: { id: true, kind: true, work_id: true, width: true, height: true, uploaded_at: true } },
  files: { select: { kind: true, size_bytes: true, created_at: true } },
  install: { include: INSTALL },
  closer: { select: { name: true } },
} satisfies Prisma.RecceInclude;

type Detail = Prisma.RecceGetPayload<{ include: typeof DETAIL }>;

const GIVEN_FIELDS = ["store_name", "area_name", "address", "manager_name", "manager_phone"] as const;
type Given = Partial<Record<(typeof GIVEN_FIELDS)[number], string | null>>;
const GIVEN_LABEL: Record<(typeof GIVEN_FIELDS)[number], string> = {
  store_name: "Store",
  area_name: "Area",
  address: "Address",
  manager_name: "Manager",
  manager_phone: "Phone",
};
const givenOf = (r: { given: Prisma.JsonValue }): Given | null =>
  r.given && typeof r.given === "object" && !Array.isArray(r.given) ? (r.given as Given) : null;

/** What the paster corrected in the details the office gave (owner, 2026-12-27). */
function corrections(r: { given: Prisma.JsonValue } & Record<(typeof GIVEN_FIELDS)[number], string | null>) {
  const given = givenOf(r);
  if (!given) return [];
  return GIVEN_FIELDS.flatMap((f) => {
    if (!(f in given)) return [];
    const from = given[f] ?? "";
    const to = r[f] ?? "";
    // The address found on the spot fills an empty one or a map link: nothing was wrong there.
    if (from === to || (f === "address" && (!from || isLink(from)))) return [];
    return [{ field: f, label: GIVEN_LABEL[f], from, to }];
  });
}

/** True when the area is not (yet) in the Locations list orders pick from. */
async function areaIsNew(name: string): Promise<boolean> {
  if (!name.trim()) return false;
  const areas = await prisma.area.findMany({ where: { is_active: true }, select: { name: true } });
  return !areas.some((a) => lowerKey(a.name) === lowerKey(name) || nameKey(a.name) === nameKey(name));
}

/** Area names in the Locations list, as keys, for marking many rows at once. */
async function areaKeys(): Promise<Set<string>> {
  const areas = await prisma.area.findMany({ where: { is_active: true }, select: { name: true } });
  return new Set(areas.flatMap((a) => [lowerKey(a.name), nameKey(a.name)]));
}
const isNewArea = (keys: Set<string>, name: string) => !!name.trim() && !keys.has(lowerKey(name)) && !keys.has(nameKey(name));

/** Closed without an order (owner, 2027-01-02): when, by whom and why; null while it is open. */
const closedOf = (r: { closed_at: Date | null; close_reason: string | null; closer: { name: string } | null }) =>
  r.closed_at ? { at: r.closed_at, by: r.closer?.name ?? null, reason: r.close_reason ?? "" } : null;

/**
 * Which of these recces this person may close and open again: the Admin all, a CSM their own. Those
 * who only read as the Admin does, none.
 */
async function closable({ user }: Request, ids: number[]): Promise<Set<number>> {
  if (!user || user.view_only || !ids.length) return new Set();
  if (user.role === "ADMIN") return new Set(ids);
  if (user.role !== "CSM") return new Set();
  return new Set((await prisma.recce.findMany({ where: { AND: [{ id: { in: ids } }, recceOfCsm(user.id)] }, select: { id: true } })).map((r) => r.id));
}

function serialize(r: Detail, viewer: { id: number; role: string }, areaNew = false, mayClose = false) {
  const shot = (kind: string, workId: number | null = null) => {
    const s = r.shots.find((x) => x.kind === kind && x.work_id === workId);
    return s ? { id: s.id, width: s.width, height: s.height } : null;
  };
  const works = r.works.map((w) => {
    const wi = Number(w.width_in);
    const hi = Number(w.height_in);
    return {
      id: w.id,
      seq: w.seq,
      media_id: w.media_id,
      media_name: w.media_name,
      placement: w.placement,
      width_in: wi,
      height_in: hi,
      qty: w.qty,
      sft: sftOf(wi, hi, w.qty),
      photo: shot("WORK", w.id),
      /** The installed work (2026-12-27); a photo sent back stays to be seen until the new one. */
      after: shot("AFTER", w.id),
      after_at: w.after_at,
      after_by: w.installer?.name ?? null,
      redo_reason: w.redo_reason,
    };
  });
  const mine = r.created_by === viewer.id;
  const owner = csmIn(r.client, r.branch_id)?.csmUser;
  return {
    id: r.id,
    recce_no: r.recce_no,
    status: r.status,
    client_id: r.client_id,
    client_name: r.client_name,
    /** Short name, or the whole name when it has none: what lists show (owner, 2026-12-14). */
    client_label: clientLabel(r.client_name, r.client?.short_name),
    client_csm: owner ? { id: owner.id, name: owner.name } : r.client_id ? null : (r.lead?.csm ?? null),
    /** Given out on a lead: its company stands in for the client until the lead's order. */
    lead: r.lead ? { id: r.lead.id, lead_no: r.lead.lead_no } : null,
    store_name: r.store_name,
    area_name: r.area_name,
    address: r.address,
    manager_name: r.manager_name,
    manager_phone: r.manager_phone,
    lat: r.lat,
    lng: r.lng,
    accuracy_m: r.accuracy_m,
    located_at: r.located_at,
    notes: r.notes,
    order: r.order,
    creator: { id: r.creator.id, name: r.creator.name },
    /** The CSM or Admin who gave it out; null when the paster started it. */
    assigned_by: r.assigner?.name ?? null,
    /** For the paster to call when the store's manager does not answer. */
    assigned_by_phone: r.assigner?.phone ?? null,
    due_date: r.due_date ? dayKey(r.due_date) : null,
    planned_media: r.planned_media,
    changes: corrections(r),
    created_at: r.created_at,
    submitted_at: r.submitted_at,
    purged_at: r.purged_at,
    /** When the photos go (60 days after submit); after that only details and Excel. */
    clears_at: r.submitted_at && !r.purged_at ? clearsAt(r.submitted_at) : null,
    /** The PDF/PPT can be made: submitted, photos still on the server. */
    can_make: r.status === "SUBMITTED" && !r.purged_at,
    area_is_new: areaNew,
    photos: { outside: shot("OUTSIDE"), inside1: shot("INSIDE1"), inside2: shot("INSIDE2") },
    works,
    total_sft: Math.round(works.reduce((a, w) => a + w.sft, 0) * 100) / 100,
    total_qty: works.reduce((a, w) => a + w.qty, 0),
    files: {
      // Sizes of files already made today (null = not made yet; made on the first tap).
      pdf: r.files.find((f) => f.kind === "PDF")?.size_bytes ?? null,
      pptx: r.files.find((f) => f.kind === "PPTX")?.size_bytes ?? null,
    },
    file_name: reportBaseName(r, r.client?.short_name),
    install: installOf(r.install),
    closed: closedOf(r),
    may_close: mayClose && r.status === "SUBMITTED",
    can_edit: mine && r.status === "DRAFT",
    missing: r.status === "DRAFT" ? missingForSubmit(r) : [],
  };
}

/** The recce if this person may open it, else null. */
export async function findVisible(req: Request, id: number) {
  return prisma.recce.findFirst({ where: { AND: [{ id }, recceScope(actor(req))] }, include: DETAIL });
}

/** The recce if it is this person's own draft; answers the request itself otherwise. */
async function ownDraft(req: Request, res: Response): Promise<Detail | null> {
  const id = idOf(req.params.id);
  if (!id) return void fail(res, 400, "Invalid recce."), null;
  const r = await prisma.recce.findUnique({ where: { id }, include: DETAIL });
  if (!r || r.created_by !== req.user!.id) return void fail(res, 404, "Recce not found."), null;
  if (r.status !== "DRAFT") return void fail(res, 409, "This Recce is already submitted and can no longer be changed."), null;
  return r;
}

export const reload = (id: number) => prisma.recce.findUniqueOrThrow({ where: { id }, include: DETAIL });

/** The recce as the app shows it, with its New-area mark. */
export async function present(r: Detail, req: Request) {
  const [areaNew, close] = await Promise.all([areaIsNew(r.area_name), closable(req, [r.id])]);
  return serialize(r, actor(req), areaNew, close.has(r.id));
}

/* ------------------------------------------------------------------ pick-lists */

/** Clients, media and areas for the paster's form (pasters cannot open the Master Library). */
export async function recceOptions(req: Request, res: Response) {
  try {
    const [clients, media, areas] = await Promise.all([
      prisma.client.findMany({ where: { is_active: true }, select: { id: true, name: true, short_name: true }, orderBy: { name: "asc" } }),
      prisma.media.findMany({ where: { is_active: true, AND: [pickableMedia(req.user!.role)] }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.area.findMany({ where: { is_active: true }, select: { name: true }, orderBy: { name: "asc" } }),
    ]);
    res.json({ clients, media, areas: areas.map((a) => a.name) });
  } catch (err) {
    serverError(res, "options", err);
  }
}

const addressQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

/**
 * The street address for the location the paster just took (owner, 2026-12-12). 503 when the
 * lookup is not set up and 502 when Google fails: the paster then types the address.
 */
export async function recceAddress(req: Request, res: Response) {
  const q = addressQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json({ error: "The location is not valid." });
  try {
    const found = await findAddress(q.data.lat, q.data.lng);
    res.json(found ?? { address: null, area: null });
  } catch (err) {
    if (err instanceof AddressLookupOff) {
      return res.status(503).json({ error: "Address lookup is not set up yet. Type the address." });
    }
    console.error("[recce] address lookup:", err);
    res.status(502).json({ error: "Could not find the address. Type it in." });
  }
}

const placesQuery = z.object({
  q: z.string().trim().min(3).max(100),
  session: z.string().trim().min(8).max(64),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});
const placeQuery = z.object({ session: z.string().trim().min(8).max(64) });

/** GET /api/recces/places?q=&session= : Google's address suggestions for what the paster typed. */
export async function recceAddressSearch(req: Request, res: Response) {
  const q = placesQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json({ error: "Type at least 3 letters of the address." });
  try {
    const near = q.data.lat != null && q.data.lng != null ? { lat: q.data.lat, lng: q.data.lng } : undefined;
    res.json({ places: await searchPlaces(q.data.q, q.data.session, near) });
  } catch (err) {
    if (err instanceof AddressLookupOff) return res.status(503).json({ error: "Address search is not set up yet. Use your location." });
    console.error("[recce] address search:", err);
    res.status(502).json({ error: "Address search is not working right now. Use your location." });
  }
}

/** GET /api/recces/places/:placeId?session= : the picked suggestion's full address and map point. */
export async function recceAddressPick(req: Request, res: Response) {
  const q = placeQuery.safeParse(req.query);
  const id = String(req.params.placeId ?? "");
  if (!q.success || !/^[\w-]{10,300}$/.test(id)) return res.status(400).json({ error: "Pick the address again." });
  try {
    const found = await placeDetails(id, q.data.session);
    if (!found) return res.status(404).json({ error: "That address has no map point. Pick another or use your location." });
    res.json(found);
  } catch (err) {
    if (err instanceof AddressLookupOff) return res.status(503).json({ error: "Address search is not set up yet. Use your location." });
    console.error("[recce] address pick:", err);
    res.status(502).json({ error: "Could not get that address. Try again or use your location." });
  }
}

/* ------------------------------------------------------------------ list + detail */

const listQuery = z.object({
  status: z.enum(["DRAFT", "SUBMITTED"]).optional(),
  /** "available": the PDF and PPT can still be made; "cleared": photos gone after 60 days. */
  files: z.enum(["available", "cleared"]).optional(),
  /** "waiting": no order from it yet; "closed": closed without one. */
  order: z.enum(["waiting", "closed"]).optional(),
  /** Recces given to a Paster or Helper from the office and not submitted yet. */
  assigned: z.literal("1").optional(),
  /** Submitted ones nobody asked an installation on yet, while their photos last. */
  install: z.literal("none").optional(),
  q: z.string().trim().max(100).optional(),
  client_id: z.coerce.number().int().positive().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(50),
});

export async function listRecces(req: Request, res: Response) {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) return fail(res, 400, "Invalid filters.");
  const q = parsed.data;
  try {
    const a = actor(req);
    const office = a.role === "ADMIN" || a.role === "CSM";
    // A CSM sees what they gave out themselves, though the Paster's own drafts stay hidden.
    const and: Prisma.RecceWhereInput[] =
      q.assigned && office
        ? [{ status: "DRAFT", assigned_by: a.role === "CSM" ? a.id : { not: null } }]
        : [recceScope(a), ...(office ? [] : [{ created_by: a.id }])];
    if (q.status) and.push({ status: q.status });
    if (q.client_id) and.push({ client_id: q.client_id });
    if (q.files === "available") and.push({ status: "SUBMITTED", purged_at: null });
    // One closed without an order has nothing to install.
    if (q.install) and.push({ status: "SUBMITTED", purged_at: null, install: { is: null }, closed_at: null });
    if (q.files === "cleared") and.push({ purged_at: { not: null } });
    if (q.order === "waiting") and.push(AWAITS_ORDER);
    if (q.order === "closed") and.push({ closed_at: { not: null } });
    if (q.q) {
      and.push({
        OR: [
          { recce_no: { contains: q.q, mode: "insensitive" } },
          { store_name: { contains: q.q, mode: "insensitive" } },
          { area_name: { contains: q.q, mode: "insensitive" } },
          { client_name: { contains: q.q, mode: "insensitive" } },
          { client_name: { in: await clientsByShortName(q.q) } },
          { creator: { name: { contains: q.q, mode: "insensitive" } } },
        ],
      });
    }
    // Dates are India days; the office list follows the financial year picked in the top bar.
    const IST = 330 * 60_000;
    if (q.from) and.push({ submitted_at: { gte: new Date(Date.parse(`${q.from}T00:00:00Z`) - IST) } });
    if (q.to) and.push({ submitted_at: { lt: new Date(Date.parse(`${q.to}T00:00:00Z`) - IST + 86_400_000) } });
    if (office && req.fy && !q.from && !q.to && !q.install) {
      and.push({ OR: [{ submitted_at: null }, { submitted_at: { gte: req.fy.start, lt: req.fy.end } }] });
    }
    const where: Prisma.RecceWhereInput = { AND: and };
    const [total, rows, keys] = await Promise.all([
      prisma.recce.count({ where }),
      prisma.recce.findMany({
        where,
        // Unsubmitted ones first, by the day they are wanted.
        orderBy: [{ submitted_at: { sort: "desc", nulls: "first" } }, { due_date: { sort: "asc", nulls: "last" } }, { updated_at: "desc" }],
        skip: (q.page - 1) * q.page_size,
        take: q.page_size,
        include: {
          creator: { select: { id: true, name: true } },
          assigner: { select: { name: true, phone: true } },
          client: { select: { short_name: true } },
          order: { select: { id: true, order_no: true } },
          install: { select: { finished_at: true } },
          closer: { select: { name: true } },
          works: { select: { width_in: true, height_in: true, qty: true } },
          files: { select: { kind: true, size_bytes: true } },
        },
      }),
      areaKeys(),
    ]);
    const close = await closable(req, rows.map((r) => r.id));
    res.json({
      total,
      page: q.page,
      page_size: q.page_size,
      recces: rows.map((r) => ({
        id: r.id,
        recce_no: r.recce_no,
        status: r.status,
        client_name: r.client_name,
        client_label: clientLabel(r.client_name, r.client?.short_name),
        store_name: r.store_name,
        area_name: r.area_name,
        address: r.address,
        manager_name: r.manager_name,
        manager_phone: r.manager_phone,
        lat: r.lat,
        lng: r.lng,
        notes: r.notes,
        creator: r.creator,
        assigned_by: r.assigner?.name ?? null,
        assigned_by_phone: r.assigner?.phone ?? null,
        due_date: r.due_date ? dayKey(r.due_date) : null,
        planned_media: r.planned_media,
        changes: corrections(r),
        order: r.order,
        closed: closedOf(r),
        may_close: close.has(r.id) && r.status === "SUBMITTED",
        /** Its installation: asked for, finished, or null when nobody asked. */
        install: r.install ? (r.install.finished_at ? "DONE" : "OPEN") : null,
        created_at: r.created_at,
        updated_at: r.updated_at,
        submitted_at: r.submitted_at,
        works: r.works.length,
        total_sft: Math.round(r.works.reduce((s, w) => s + sftOf(Number(w.width_in), Number(w.height_in), w.qty), 0) * 100) / 100,
        can_make: r.status === "SUBMITTED" && !r.purged_at,
        purged_at: r.purged_at,
        clears_at: r.submitted_at && !r.purged_at ? clearsAt(r.submitted_at) : null,
        area_is_new: isNewArea(keys, r.area_name),
        file_name: reportBaseName(r, r.client?.short_name),
      })),
    });
  } catch (err) {
    serverError(res, "list", err);
  }
}

export async function getRecce(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid recce.");
  try {
    const r = await findVisible(req, id);
    if (!r) return fail(res, 404, "Recce not found.");
    res.json(await present(r, req));
  } catch (err) {
    serverError(res, "get", err);
  }
}

/* ------------------------------------------------------------------ draft: store details */

export const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const PHONE_RE = /^[+\d][\d\s-]{5,18}$/;

const headerBody = z
  .object({
    client_id: z.number().int().positive().nullable(),
    store_name: z.string().trim().max(120),
    area_name: z.string().trim().max(80),
    address: optText(300),
    manager_name: optText(80),
    manager_phone: optText(20).refine((v) => !v || PHONE_RE.test(v), "Enter a valid phone number."),
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
    accuracy_m: z.number().min(0).max(100_000).nullable(),
    notes: optText(1000),
  })
  .partial();

async function applyHeader(body: unknown, res: Response): Promise<Prisma.RecceUncheckedUpdateInput | null> {
  const parsed = headerBody.safeParse(body ?? {});
  if (!parsed.success) return void fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid details."), null;
  const b = parsed.data;
  const data: Prisma.RecceUncheckedUpdateInput = { ...b };
  if (b.client_id !== undefined) {
    if (b.client_id === null) data.client_name = "";
    else {
      const c = await prisma.client.findFirst({ where: { id: b.client_id, is_active: true }, select: { name: true } });
      if (!c) return void fail(res, 400, "Pick a client from the list."), null;
      data.client_name = c.name;
    }
  }
  if (b.lat !== undefined || b.lng !== undefined) {
    if ((b.lat == null) !== (b.lng == null)) return void fail(res, 400, "Location needs both latitude and longitude."), null;
    data.located_at = b.lat == null ? null : new Date();
  }
  return data;
}

export async function createRecce(req: Request, res: Response) {
  try {
    // Those the office gave do not count, or a full task list would stop the paster's own.
    const drafts = await prisma.recce.count({ where: { created_by: req.user!.id, status: "DRAFT", assigned_by: null } });
    if (drafts >= MAX_DRAFTS) return fail(res, 409, `You already have ${drafts} unfinished Recces. Submit or delete one first.`);
    const data = await applyHeader(req.body, res);
    if (!data) return;
    const created = await prisma.recce.create({ data: { ...(data as Prisma.RecceUncheckedCreateInput), created_by: req.user!.id } });
    res.status(201).json(await present(await reload(created.id), req));
  } catch (err) {
    serverError(res, "create", err);
  }
}

export async function updateRecce(req: Request, res: Response) {
  try {
    const r = await ownDraft(req, res);
    if (!r) return;
    const data = await applyHeader(req.body, res);
    if (!data) return;
    // A Recce from the office keeps its client, and a lead's its company.
    if (r.lead_id || (r.assigned_by && r.client_id)) {
      delete data.client_id;
      delete data.client_name;
    }
    await prisma.recce.update({ where: { id: r.id }, data });
    res.json(await present(await reload(r.id), req));
  } catch (err) {
    serverError(res, "update", err);
  }
}

/* ------------------------------------------------------------------ draft: works */

/** At most two decimal places (owner, 2026-12-13). */
const twoPlaces = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

const workBody = z.object({
  media_id: z.number().int().positive(),
  placement: z.string().trim().max(200).default(""),
  width_in: z.number().positive("Width must be more than 0.").max(10_000, "Width is too large.").refine(twoPlaces, "Width can have at most 2 decimal places."),
  height_in: z.number().positive("Height must be more than 0.").max(10_000, "Height is too large.").refine(twoPlaces, "Height can have at most 2 decimal places."),
  qty: z.number().int().min(1, "Qty must be at least 1.").max(10_000),
});

async function mediaName(id: number, role: string) {
  return (await prisma.media.findFirst({ where: { id, is_active: true, AND: [pickableMedia(role)] }, select: { name: true } }))?.name ?? null;
}

export async function addWork(req: Request, res: Response) {
  try {
    const r = await ownDraft(req, res);
    if (!r) return;
    if (r.works.length >= MAX_WORKS) return fail(res, 409, `A Recce can have up to ${MAX_WORKS} works.`);
    const parsed = workBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid work.");
    const name = await mediaName(parsed.data.media_id, req.user!.role);
    if (!name) return fail(res, 400, "Pick a media from the list.");
    const seq = (r.works.at(-1)?.seq ?? 0) + 1;
    const work = await prisma.recceWork.create({ data: { ...parsed.data, recce_id: r.id, seq, media_name: name } });
    await prisma.recce.update({ where: { id: r.id }, data: { updated_at: new Date() } });
    res.status(201).json({ work_id: work.id, recce: await present(await reload(r.id), req) });
  } catch (err) {
    serverError(res, "add work", err);
  }
}

export async function updateWork(req: Request, res: Response) {
  try {
    const r = await ownDraft(req, res);
    if (!r) return;
    const work = r.works.find((w) => w.id === idOf(req.params.workId));
    if (!work) return fail(res, 404, "Work not found.");
    const parsed = workBody.partial().safeParse(req.body);
    if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid work.");
    const data: Prisma.RecceWorkUncheckedUpdateInput = { ...parsed.data };
    if (parsed.data.media_id && parsed.data.media_id !== work.media_id) {
      const name = await mediaName(parsed.data.media_id, req.user!.role);
      if (!name) return fail(res, 400, "Pick a media from the list.");
      data.media_name = name;
    }
    await prisma.recceWork.update({ where: { id: work.id }, data });
    await prisma.recce.update({ where: { id: r.id }, data: { updated_at: new Date() } });
    res.json(await present(await reload(r.id), req));
  } catch (err) {
    serverError(res, "update work", err);
  }
}

export async function removeWork(req: Request, res: Response) {
  try {
    const r = await ownDraft(req, res);
    if (!r) return;
    const work = r.works.find((w) => w.id === idOf(req.params.workId));
    if (!work) return fail(res, 404, "Work not found.");
    await deleteShots({ work_id: work.id });
    await prisma.$transaction(async (tx) => {
      await tx.recceWork.delete({ where: { id: work.id } });
      // close the gap so works stay numbered 1, 2, 3 ...
      const rest = await tx.recceWork.findMany({ where: { recce_id: r.id }, orderBy: { seq: "asc" }, select: { id: true } });
      for (const [i, w] of rest.entries()) await tx.recceWork.update({ where: { id: w.id }, data: { seq: i + 1 } });
      await tx.recce.update({ where: { id: r.id }, data: { updated_at: new Date() } });
    });
    res.json(await present(await reload(r.id), req));
  } catch (err) {
    serverError(res, "remove work", err);
  }
}

/* ------------------------------------------------------------------ draft: photos */

const SLOT_KIND: Record<string, "OUTSIDE" | "INSIDE1" | "INSIDE2"> = { outside: "OUTSIDE", inside1: "INSIDE1", inside2: "INSIDE2" };

/**
 * Saves a photo for a slot (outside, inside1, inside2, or work-<id>), replacing the one there.
 * The phone sends a JPEG it has already turned upright, shrunk and tagged with the location.
 */
export async function uploadPhoto(req: Request, res: Response) {
  try {
    const r = await ownDraft(req, res);
    if (!r) return;
    const slot = String(req.params.slot);
    let kind: "OUTSIDE" | "INSIDE1" | "INSIDE2" | "WORK";
    let workId: number | null = null;
    if (SLOT_KIND[slot]) kind = SLOT_KIND[slot];
    else if (/^work-\d+$/.test(slot)) {
      kind = "WORK";
      workId = Number(slot.slice(5));
      if (!r.works.some((w) => w.id === workId)) return fail(res, 404, "Work not found.");
    } else return fail(res, 400, "Unknown photo.");

    const data = req.body as Buffer;
    if (!Buffer.isBuffer(data) || !data.length) return fail(res, 400, "No photo was sent.");
    const size = jpegSize(data);
    if (!size) return fail(res, 400, "The photo could not be read. Please take it again.");

    const stored = await putShotBytes(r.id, data);
    await deleteShots(kind === "WORK" ? { work_id: workId } : { recce_id: r.id, kind });
    await prisma.$transaction(async (tx) => {
      const shot = await tx.recceShot.create({
        data: { recce_id: r.id, kind, work_id: workId, width: size.width, height: size.height, size_bytes: data.length, storage: stored.storage, storage_key: stored.key },
      });
      if (stored.storage === "db") await tx.recceShotBlob.create({ data: { shot_id: shot.id, data } });
      await tx.recce.update({ where: { id: r.id }, data: { updated_at: new Date() } });
    });
    res.json(await present(await reload(r.id), req));
  } catch (err) {
    serverError(res, "upload photo", err);
  }
}

/** A photo, while it still exists (until the report is made). */
export async function getPhoto(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const shotId = idOf(req.params.shotId);
  if (!id || !shotId) return fail(res, 400, "Invalid photo.");
  try {
    const r = await prisma.recce.findFirst({ where: { AND: [{ id }, recceScope(actor(req))] }, select: { id: true } });
    if (!r) return fail(res, 404, "Photo not found.");
    const shot = await prisma.recceShot.findFirst({ where: { id: shotId, recce_id: id } });
    const data = shot ? await readShot(shot) : null;
    if (!data) return fail(res, 404, "Photo not found.");
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");
    res.send(data);
  } catch (err) {
    serverError(res, "photo", err);
  }
}

/* ------------------------------------------------------------------ submit, retry, delete */

export async function submitRecce(req: Request, res: Response) {
  try {
    const r = await ownDraft(req, res);
    if (!r) return;
    const missing = missingForSubmit(r);
    if (missing.length) return res.status(400).json({ message: missing[0], missing });
    await prisma.$transaction(async (tx) => {
      const recce_no = await nextRecceNo(tx);
      // Only the draft moves, so two quick taps cannot submit it twice.
      const moved = await tx.recce.updateMany({
        where: { id: r.id, status: "DRAFT" },
        data: { status: "SUBMITTED", recce_no, submitted_at: new Date() },
      });
      if (!moved.count) throw new Error("not a draft");
    });
    afterSubmit(r.id);
    res.json(await present(await reload(r.id), req));
  } catch (err: any) {
    if (err?.message === "not a draft") return fail(res, 409, "This Recce is already submitted.");
    serverError(res, "submit", err);
  }
}

/** The paster deletes their own draft; the Admin may delete any recce. */
export async function removeRecce(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid recce.");
  try {
    const r = await prisma.recce.findUnique({ where: { id }, select: { created_by: true, status: true } });
    const admin = req.user!.role === "ADMIN";
    if (!r || (!admin && r.created_by !== req.user!.id)) return fail(res, 404, "Recce not found.");
    if (!admin && r.status !== "DRAFT") return fail(res, 409, "A submitted Recce can only be deleted by the admin.");
    await deleteRecce(id);
    res.json({ ok: true });
  } catch (err) {
    serverError(res, "delete", err);
  }
}

/* ------------------------------------------------------------------ files */

/**
 * The PDF or PPT of a submitted recce, made on this tap if it was not made earlier today
 * (owner, 2026-12-12). 60 days after submit the photos are gone and it can no longer be made.
 */
export async function downloadFile(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const kind = String(req.params.kind).toUpperCase();
  if (!id || (kind !== "PDF" && kind !== "PPTX")) return fail(res, 400, "Invalid file.");
  try {
    const r = await prisma.recce.findFirst({ where: { AND: [{ id }, recceScope(actor(req))] }, select: { id: true } });
    if (!r) return fail(res, 404, "Recce not found.");
    const file = await reportFile(id, kind);
    res.setHeader("Content-Type", FILE_MIME[kind]);
    res.setHeader("Content-Disposition", contentDisposition(file.name, !(req.query.inline === "1" && kind === "PDF")));
    res.setHeader("Cache-Control", "private, no-store");
    res.send(file.data);
  } catch (err) {
    if (err instanceof ReportUnavailable) return fail(res, 410, err.message);
    serverError(res, "download", err);
  }
}

/**
 * A link that downloads the Recce's PDF or PPT without signing in, valid until its photos are
 * cleared (owner, 2026-12-14: phones will not share a .pptx file, so "Share PPT" sends this link).
 */
export async function shareLink(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const kind = String(req.params.kind).toUpperCase();
  if (!id || (kind !== "PDF" && kind !== "PPTX")) return fail(res, 400, "Invalid file.");
  try {
    const r = await prisma.recce.findFirst({
      where: { AND: [{ id }, recceScope(actor(req))] },
      select: { status: true, submitted_at: true, purged_at: true },
    });
    if (!r) return fail(res, 404, "Recce not found.");
    if (r.status !== "SUBMITTED" || !r.submitted_at || r.purged_at) return fail(res, 410, "The PDF and PPT of this Recce can no longer be made.");
    const expires = clearsAt(r.submitted_at);
    const base = APP_URL || `${req.protocol}://${req.get("host")}`;
    res.json({ url: `${base}/api/recce-share/${shareToken(id, kind, expires)}`, expires_at: expires.toISOString() });
  } catch (err) {
    serverError(res, "share link", err);
  }
}

/** The file behind a share link. No sign-in: the signed link is the permission. */
export async function publicFile(req: Request, res: Response) {
  const t = readShareToken(String(req.params.token ?? ""));
  if (!t) return void res.status(404).type("text/plain").send("This link is not valid or has expired.");
  try {
    const file = await reportFile(t.recceId, t.kind);
    res.setHeader("Content-Type", FILE_MIME[t.kind]);
    res.setHeader("Content-Disposition", contentDisposition(file.name, true));
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.send(file.data);
  } catch (err) {
    if (err instanceof ReportUnavailable) return void res.status(410).type("text/plain").send(err.message);
    serverError(res, "share file", err);
  }
}

/* ------------------------------------------------------------------ office */

const linkBody = z.object({ order_no: z.string().trim().max(30).nullable() });

/** Admin or the client's CSM links a recce to an order (or unlinks it). */
export async function linkOrder(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = linkBody.safeParse(req.body);
  if (!id || !parsed.success) return fail(res, 400, "Invalid request.");
  try {
    const r = await findVisible(req, id);
    if (!r || r.status === "DRAFT") return fail(res, 404, "Recce not found.");
    if (parsed.data.order_no && r.closed_at) return fail(res, 409, CLOSED_FIRST);
    let orderId: number | null = null;
    if (parsed.data.order_no && (await areaIsNew(r.area_name))) {
      // A paster may type an area that is not in the Locations list; an order needs it approved (owner, 2026-12-12).
      const pending = await prisma.masterNameRequest.findMany({ where: { kind: "LOCATION", status: "PENDING" }, select: { name: true } });
      if (!pending.some((p) => nameKey(p.name) === nameKey(r.area_name))) {
        const asked = await prisma.masterNameRequest.create({
          data: { kind: "LOCATION", name: properName(r.area_name), note: `From recce ${r.recce_no} (${r.store_name}), before linking order ${parsed.data.order_no.toUpperCase()}.`, requested_by: req.user!.id },
        });
        await notifyNameRequested({ id: asked.id, kind: "LOCATION", name: asked.name, by: req.user!.name, by_id: req.user!.id, details: {}, note: asked.note }).catch(() => {});
      }
      return fail(res, 409, `The area "${r.area_name}" is new. It has been sent to the Admin for approval in the Master Library. Link the order once it is approved.`);
    }
    if (parsed.data.order_no) {
      const order = await prisma.order.findFirst({
        where: { order_no: { equals: parsed.data.order_no, mode: "insensitive" } },
        select: { id: true, client_name: true },
      });
      if (!order) return fail(res, 404, `No order ${parsed.data.order_no.toUpperCase()}.`);
      if (req.user!.role === "CSM") {
        const problem = await csmMayOpen(prisma, order.client_name, req.user!.id);
        if (problem) return fail(res, 403, problem);
      }
      orderId = order.id;
    }
    // Asked again in the same step: someone may close it meanwhile.
    const done = await prisma.recce.updateMany({
      where: { id, ...(orderId ? { closed_at: null } : {}) },
      data: { order_id: orderId, linked_by: orderId ? req.user!.id : null, linked_at: orderId ? new Date() : null },
    });
    if (!done.count) return fail(res, 409, CLOSED_FIRST);
    res.json(await present(await reload(id), req));
  } catch (err) {
    serverError(res, "link order", err);
  }
}

const CLOSED_FIRST = "This Recce is closed. Open it again before you link an order.";

const closeBody = z.object({
  reason: z.enum(CLOSE_REASONS),
  /** Said with "Other". */
  note: optText(200),
});

/** The submitted recce if this person may close it or open it again; answers the request itself otherwise. */
async function ownSubmitted(req: Request, res: Response): Promise<Detail | null> {
  const id = idOf(req.params.id);
  if (!id) return void fail(res, 400, "Invalid recce."), null;
  const r = await findVisible(req, id);
  if (!r || r.status === "DRAFT") return void fail(res, 404, "Recce not found."), null;
  if (!(await closable(req, [id])).has(id)) return void fail(res, 403, "Only the client's CSM or the Admin can do this."), null;
  return r;
}

/**
 * Closes a recce no order will come from (owner, 2027-01-02), so that it stops waiting in Pending
 * Tasks. The client's CSM or the Admin; it can be opened again.
 */
export async function closeRecce(req: Request, res: Response) {
  const parsed = closeBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, "Pick why this Recce is closed.");
  try {
    const r = await ownSubmitted(req, res);
    if (!r) return;
    const { reason, note } = parsed.data;
    // Only one that still waits moves: it may have got its order, or been closed, a moment ago.
    const done = await prisma.recce.updateMany({
      where: { id: r.id, ...AWAITS_ORDER },
      data: { closed_at: new Date(), closed_by: req.user!.id, close_reason: reason === "Other" && note ? `Other: ${note}` : reason },
    });
    if (!done.count) return fail(res, 409, r.order ? `This Recce has order ${r.order.order_no}. It does not need closing.` : "This Recce was just closed or linked to an order.");
    res.json(await present(await reload(r.id), req));
  } catch (err) {
    serverError(res, "close", err);
  }
}

/** Opens a closed recce again: it waits for its order as before. */
export async function reopenRecce(req: Request, res: Response) {
  try {
    const r = await ownSubmitted(req, res);
    if (!r) return;
    await prisma.recce.updateMany({ where: { id: r.id }, data: { closed_at: null, closed_by: null, close_reason: null } });
    res.json(await present(await reload(r.id), req));
  } catch (err) {
    serverError(res, "reopen", err);
  }
}

const exportBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(MAX_EXPORT) });

async function visibleIds(req: Request, ids: number[]) {
  const rows = await prisma.recce.findMany({
    where: { AND: [{ id: { in: ids } }, { status: { not: "DRAFT" } }, recceScope(actor(req))] },
    select: { id: true },
  });
  const ok = new Set(rows.map((r) => r.id));
  return ids.filter((id, i) => ok.has(id) && ids.indexOf(id) === i);
}

const exportName = (n: number, ext: string) => `Recce-Export_${n}-recce${n === 1 ? "" : "s"}_${ddmmyyyy(new Date())}.${ext}`;

/** The picked recces' reports as one PDF, each recce starting on a new page. */
export async function exportPdf(req: Request, res: Response) {
  const parsed = exportBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, `Pick between 1 and ${MAX_EXPORT} Recces.`);
  if (parsed.data.ids.length > MAX_EXPORT_PDF) return fail(res, 400, `One PDF can hold up to ${MAX_EXPORT_PDF} Recces. Use Excel for more.`);
  try {
    const ids = await visibleIds(req, parsed.data.ids);
    if (!ids.length) return fail(res, 404, "None of the picked Recces can be exported.");
    const out = await mergedPdf(ids);
    if (!out.included) return fail(res, 410, "The photos of the picked Recces were cleared after 60 days, so no PDF can be made. Use Excel instead.");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${exportName(out.included, "pdf")}"`);
    res.setHeader("X-Recce-Skipped", String(out.skipped.length));
    res.send(out.data);
  } catch (err) {
    serverError(res, "export pdf", err);
  }
}

/** The picked Recces' reports as one PPT (owner, 2026-12-13), same limits as the PDF. */
export async function exportPptx(req: Request, res: Response) {
  const parsed = exportBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, `Pick between 1 and ${MAX_EXPORT} Recces.`);
  if (parsed.data.ids.length > MAX_EXPORT_PDF) return fail(res, 400, `One PPT can hold up to ${MAX_EXPORT_PDF} Recces. Use Excel for more.`);
  try {
    const ids = await visibleIds(req, parsed.data.ids);
    if (!ids.length) return fail(res, 404, "None of the picked Recces can be exported.");
    const out = await mergedPptx(ids);
    if (!out.data) return fail(res, 410, "The photos of the picked Recces were cleared after 60 days, so no PPT can be made. Use Excel instead.");
    res.setHeader("Content-Type", FILE_MIME.PPTX);
    res.setHeader("Content-Disposition", `attachment; filename="${exportName(out.included, "pptx")}"`);
    res.setHeader("X-Recce-Skipped", String(out.skipped.length));
    res.send(out.data);
  } catch (err) {
    serverError(res, "export pptx", err);
  }
}

/** The picked recces as Excel: a sheet of recces and a sheet of works. */
export async function exportXlsx(req: Request, res: Response) {
  const parsed = exportBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, `Pick between 1 and ${MAX_EXPORT} Recces.`);
  try {
    const ids = await visibleIds(req, parsed.data.ids);
    if (!ids.length) return fail(res, 404, "None of the picked Recces can be exported.");
    const data = await recceWorkbook(ids);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${exportName(ids.length, "xlsx")}"`);
    res.send(data);
  } catch (err) {
    serverError(res, "export xlsx", err);
  }
}

/* ------------------------------------------------------------------ admin setting */

export async function getRecceSettings(_req: Request, res: Response) {
  try {
    res.json(await recceSettings());
  } catch (err) {
    serverError(res, "settings", err);
  }
}

const recceSettings = async () => ({
  copy_email: await getSetting("recce_copy_email"),
  contacts: await getSetting("recce_contacts"),
  social: await getSetting("recce_social"),
  // 0 = nobody. The Admin who stands in for the CSM on clients with none of their own.
  house_admin_id: await getSetting("recce_house_admin"),
  admins: await prisma.user.findMany({
    where: { role: "ADMIN", is_active: true, deleted_at: null },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  }),
});

/** A social page link: empty, or a full https:// address ("instagram.com/x" gets https:// added). */
const socialLink = z
  .string()
  .trim()
  .max(200)
  .transform((v) => (v && !/^https?:\/\//i.test(v) ? `https://${v}` : v.replace(/^http:\/\//i, "https://")))
  .refine((v) => v === "" || /^https:\/\/[^\s.]+\.\S+$/.test(v), "Enter a full link, like https://instagram.com/yourpage, or leave it empty.");
const socialBody = z.object({
  instagram: socialLink,
  x: socialLink,
  linkedin: socialLink,
  youtube: socialLink,
  facebook: socialLink,
});

const contactsBody = z.object({
  company: z.string().trim().min(2, "Enter the company name.").max(120),
  phone: z.string().trim().max(120),
  email: z.union([z.literal(""), z.string().trim().email("Enter a valid contact email, or leave it empty.").max(120)]),
  website: z.string().trim().max(120),
  address: z.string().trim().max(300),
});

/** Saves the hidden copy address, and/or the contact details and social links on the reports' last page. */
export async function updateRecceSettings(req: Request, res: Response) {
  const body = req.body ?? {};
  if (body.copy_email === undefined && body.contacts === undefined && body.social === undefined && body.house_admin_id === undefined)
    return fail(res, 400, "Nothing to save.");
  try {
    if (body.copy_email !== undefined) {
      const value = typeof body.copy_email === "string" ? body.copy_email.trim() : null;
      if (value === null || !(await setSetting("recce_copy_email", value, req.user!.id))) {
        return fail(res, 400, "Enter a valid email address, or leave it empty.");
      }
    }
    if (body.contacts !== undefined) {
      const parsed = contactsBody.safeParse(body.contacts);
      if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Check the contact details.");
      if (!(await setSetting("recce_contacts", parsed.data, req.user!.id))) return fail(res, 400, "Check the contact details.");
    }
    if (body.social !== undefined) {
      const parsed = socialBody.safeParse(body.social);
      if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Check the social links.");
      if (!(await setSetting("recce_social", parsed.data, req.user!.id))) return fail(res, 400, "Check the social links.");
    }
    if (body.house_admin_id !== undefined) {
      const id = body.house_admin_id === null ? 0 : body.house_admin_id;
      if (!Number.isInteger(id) || id < 0) return fail(res, 400, "Pick an Admin, or nobody.");
      if (id && !(await prisma.user.findFirst({ where: { id, role: "ADMIN", is_active: true, deleted_at: null }, select: { id: true } })))
        return fail(res, 400, "That person is not an active Admin.");
      await setSetting("recce_house_admin", id, req.user!.id);
    }
    // Files already made today still carry the old details: drop them, the next tap remakes them.
    if (body.contacts !== undefined || body.social !== undefined || body.house_admin_id !== undefined) await prisma.recceFile.deleteMany({});
    res.json(await recceSettings());
  } catch (err) {
    serverError(res, "settings", err);
  }
}

/* ------------------------------------------------------------------ tasks from Excel */

/** GET /api/recces/tasks-template?client_id= : the sheet for one client, its name filled in. */
export async function tasksTemplateFile(req: Request, res: Response) {
  const clientId = idOf(req.query.client_id);
  if (!clientId) return fail(res, 400, "Pick the client first.");
  try {
    const client = await prisma.client.findFirst({ where: { AND: [{ id: clientId }, quotableClients(actor(req))] }, select: { name: true, short_name: true } });
    if (!client) return fail(res, 404, "Pick a client you look after.");
    const [areas, media, people] = await Promise.all([activeAreas(), activeMedia(req.user!.role), surveyors()]);
    // Two people of one name are listed by username, which the upload also matches.
    const same = new Map<string, number>();
    for (const p of people) same.set(lowerKey(p.name), (same.get(lowerKey(p.name)) ?? 0) + 1);
    const label = clientLabel(client.name, client.short_name).replace(/[^A-Za-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", contentDisposition(`Recce List ${label}`.trim() + ".xlsx", true));
    res.send(tasksTemplate({ client: client.name, areas: areas.map((a) => a.name), media, people: people.map((p) => (same.get(lowerKey(p.name)) === 1 ? p.name : p.username)) }));
  } catch (err) {
    serverError(res, "tasks template", err);
  }
}

/** Those a recce can be given to: active Pasters and Helpers (a Helper since 2026-12-20). */
export const surveyors = () =>
  prisma.user.findMany({
    where: { is_active: true, deleted_at: null, OR: [{ role: { in: ["PASTER", "HELPER"] } }, { extra_roles: { hasSome: ["PASTER", "HELPER"] } }] },
    select: { id: true, name: true, username: true, emp_code: true },
    orderBy: { name: "asc" },
  });
export const activeAreas = () => prisma.area.findMany({ where: { is_active: true }, select: { name: true }, orderBy: { name: "asc" } });
export const findArea = (areas: { name: string }[], name: string) =>
  areas.find((a) => lowerKey(a.name) === lowerKey(name)) ?? areas.find((a) => nameKey(a.name) === nameKey(name));

/** What the upload screen picks from: the CSM's clients A to Z, the areas and the people. */
export async function taskOptions(req: Request, res: Response) {
  try {
    const [clients, areas, people, media] = await Promise.all([
      prisma.client.findMany({ where: quotableClients(actor(req)), select: { id: true, name: true, short_name: true } }),
      activeAreas(),
      surveyors(),
      activeMedia(req.user!.role),
    ]);
    res.json({
      clients: clients
        .map((c) => ({ id: c.id, label: clientLabel(c.name, c.short_name) }))
        .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base", numeric: true })),
      areas: areas.map((a) => a.name),
      people: people.map((p) => ({ id: p.id, name: p.name, username: p.username })),
      media,
    });
  } catch (err) {
    serverError(res, "task options", err);
  }
}

/**
 * Reads the uploaded sheet for the client picked first (owner, 2026-12-25). Nothing is made: the
 * rows go back with the area and the person matched where they can be, so that the CSM corrects
 * the rest on the screen before assigning.
 */
export async function previewTasks(req: Request, res: Response) {
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || !buf.length) return fail(res, 400, "Choose the Excel file.");
  const clientId = idOf(req.query.client_id);
  if (!clientId) return fail(res, 400, "Pick the client first.");
  try {
    const client = await prisma.client.findFirst({ where: { AND: [{ id: clientId }, quotableClients(actor(req))] }, select: { name: true, short_name: true } });
    if (!client) return fail(res, 400, "Pick a client you look after.");
    const { rows, problem } = readTasks(buf);
    if (problem) return fail(res, 400, problem);
    const other = rows.find((r) => r.client && ![client.name, client.short_name ?? ""].some((n) => n && lowerKey(n) === lowerKey(r.client)));
    if (other) return fail(res, 400, `Row ${other.row} is for "${other.client}", not the client you picked. Upload one client at a time.`);
    const [areas, people, media] = await Promise.all([activeAreas(), surveyors(), activeMedia(req.user!.role)]);
    res.json({
      rows: rows.map(({ client: _client, paster, ...r }) => {
        const p = paster.toUpperCase();
        const byLogin = people.filter((u) => u.username === p || (u.emp_code && u.emp_code.toUpperCase() === p));
        const named = byLogin.length ? byLogin : people.filter((u) => lowerKey(u.name) === lowerKey(paster));
        return {
          ...r,
          area_name: findArea(areas, r.area_name)?.name ?? r.area_name,
          planned_media: [...new Set(r.planned_media.map((m) => findName(media, m) ?? m))],
          /** As written in the sheet, shown when nobody (or more than one person) matches it. */
          paster,
          paster_id: paster && named.length === 1 ? named[0].id : null,
        };
      }),
    });
  } catch (err) {
    serverError(res, "preview tasks", err);
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const taskBody = z.object({
  store_name: z.string().trim().max(120),
  area_name: z.string().trim().max(80),
  address: optText(300),
  manager_name: optText(80),
  manager_phone: optText(20),
  paster_id: z.number().int().positive().nullable(),
  notes: optText(1000),
  /** The day to do it by, as YYYY-MM-DD. */
  due_date: optText(40),
  /** Media names to measure. */
  planned_media: z.array(z.string().trim().min(1).max(200)).max(MAX_WORKS).default([]),
});
type TaskInput = z.infer<typeof taskBody>;

const assignBody = z.object({
  client_id: z.number().int().positive(),
  rows: z
    .array(taskBody)
    .min(1, "There are no rows to assign.")
    .max(MAX_TASK_ROWS, `Assign at most ${MAX_TASK_ROWS} rows at a time.`),
});

const activeMedia = async (role: string) =>
  (await prisma.media.findMany({ where: { is_active: true, AND: [pickableMedia(role)] }, select: { name: true }, orderBy: { name: "asc" } })).map((m) => m.name);
const findName = (names: string[], name: string) =>
  names.find((n) => lowerKey(n) === lowerKey(name)) ?? names.find((n) => nameKey(n) === nameKey(name));

/** A real day written as YYYY-MM-DD. */
export const isDay = (v: string) => DAY_RE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/**
 * Checks rows before they are given out or changed, against the lists as they stand now.
 * `kept` is the date and the media a Recce already has: those may stay though the day has passed
 * or the media was archived.
 */
async function checkTasks(rows: TaskInput[], role: string, kept?: { due_date: string | null; planned_media: string[] }) {
  const [areas, people, media] = await Promise.all([activeAreas(), surveyors(), activeMedia(role)]);
  const known = [...media, ...(kept?.planned_media ?? [])];
  const today = todayIST();
  /** `row` counts from 0, as the rows were sent. */
  const problems: { row: number; field: string; message: string }[] = [];
  const made = rows.map((r, row) => {
    const area = r.area_name ? findArea(areas, r.area_name) : undefined;
    const person = people.find((p) => p.id === r.paster_id);
    if (!r.store_name) problems.push({ row, field: "store_name", message: "Enter the store name." });
    if (!area) problems.push({ row, field: "area_name", message: r.area_name ? `"${r.area_name}" is not in Locations.` : "Pick the area." });
    if (r.manager_phone && !PHONE_RE.test(r.manager_phone)) problems.push({ row, field: "manager_phone", message: "Enter a valid phone number." });
    if (r.due_date && r.due_date !== kept?.due_date) {
      if (!isDay(r.due_date)) problems.push({ row, field: "due_date", message: `"${r.due_date}" is not a date.` });
      else if (r.due_date < today) problems.push({ row, field: "due_date", message: "The Recce date has passed." });
    }
    const names = r.planned_media.map((m) => ({ typed: m, name: findName(known, m) }));
    const unknown = names.find((n) => !n.name);
    if (unknown) problems.push({ row, field: "planned_media", message: `"${unknown.typed}" is not in the media list.` });
    if (!person) problems.push({ row, field: "paster_id", message: "Pick an active Paster or Helper." });
    const given = {
      store_name: r.store_name,
      area_name: area?.name ?? "",
      address: r.address,
      manager_name: r.manager_name,
      manager_phone: r.manager_phone,
    };
    return { given, notes: r.notes, due_date: r.due_date, planned_media: [...new Set(names.flatMap((n) => (n.name ? [n.name] : [])))], person };
  });
  return { made, problems };
}

/**
 * Gives the corrected rows out (owner, 2026-12-25). Every row must be right before any is made.
 * Each becomes a draft Recce owned by its Paster or Helper, who finds it on their dashboard and
 * Recce list with the manager, the phone number and the place already filled in.
 */
export async function assignTasks(req: Request, res: Response) {
  const parsed = assignBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Check the rows.");
  const { client_id, rows } = parsed.data;
  try {
    const client = await prisma.client.findFirst({ where: { AND: [{ id: client_id }, quotableClients(actor(req))] }, select: { id: true, name: true, short_name: true } });
    if (!client) return fail(res, 400, "Pick a client you look after.");
    const { made, problems } = await checkTasks(rows, req.user!.role);
    if (problems.length) return res.status(400).json({ message: `Row ${problems[0].row + 1}: ${problems[0].message}`, problems });
    const ids = await prisma.$transaction(
      made.map((m) =>
        prisma.recce.create({
          data: {
            created_by: m.person!.id,
            assigned_by: req.user!.id,
            client_id: client.id,
            client_name: client.name,
            ...m.given,
            given: m.given,
            notes: m.notes,
            due_date: m.due_date ? parseDay(m.due_date) : null,
            planned_media: m.planned_media,
          },
          select: { id: true },
        }),
      ),
    );
    const label = clientLabel(client.name, client.short_name);
    await Promise.all(
      made.map((m, i) =>
        notifyUser(m.person!.id, "New Recce to do", newTask(m.given, label, m.due_date), "info", null, `/field/recce/${ids[i].id}`).catch(() => undefined),
      ),
    );
    const perPerson = new Map<number, { name: string; count: number }>();
    for (const m of made) perPerson.set(m.person!.id, { name: m.person!.name, count: (perPerson.get(m.person!.id)?.count ?? 0) + 1 });
    res.status(201).json({ created: made.length, pasters: [...perPerson.values()] });
  } catch (err) {
    serverError(res, "assign tasks", err);
  }
}

export const dayText = (day: string) => day.split("-").reverse().join("/");
const newTask = (g: { store_name: string; area_name: string }, client: string, due: string | null) =>
  `${g.store_name}, ${g.area_name} for ${client}.${due ? ` Do it by ${dayText(due)}.` : ""}`;

/** An unsubmitted Recce the office gave out, if this person may change it: a CSM their own, the Admin any. */
async function givenDraft(req: Request, res: Response): Promise<Detail | null> {
  const id = idOf(req.params.id);
  if (!id) return void fail(res, 400, "Invalid recce."), null;
  const r = await prisma.recce.findUnique({ where: { id }, include: DETAIL });
  const may = r?.assigned_by && (req.user!.role === "ADMIN" || r.assigned_by === req.user!.id);
  if (!r || !may) return void fail(res, 404, "Recce not found."), null;
  if (r.status !== "DRAFT") return void fail(res, 409, "This Recce is already submitted and can no longer be changed."), null;
  return r;
}

/**
 * Corrects a Recce given out, or gives it to someone else, until it is submitted (owner,
 * 2026-12-27). Photos and works already added stay with it. Those it concerns are told.
 */
export async function changeTask(req: Request, res: Response) {
  const parsed = taskBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Check the details.");
  try {
    const r = await givenDraft(req, res);
    if (!r) return;
    const due = r.due_date ? dayKey(r.due_date) : null;
    const { made, problems } = await checkTasks([parsed.data], req.user!.role, { due_date: due, planned_media: r.planned_media });
    if (problems.length) return res.status(400).json({ message: problems[0].message, problems });
    const m = made[0];
    // What the office changes now is what it gives; the paster's other corrections stay marked.
    const given: Given = { ...givenOf(r) };
    let changed = false;
    for (const f of GIVEN_FIELDS) {
      if ((m.given[f] ?? "") === (r[f] ?? "")) continue;
      Object.assign(given, { [f]: m.given[f] });
      changed = true;
    }
    changed ||= m.notes !== r.notes || m.due_date !== due || m.planned_media.join("\n") !== r.planned_media.join("\n");
    const moved = m.person!.id !== r.created_by;
    if (changed || moved) {
      const done = await prisma.recce.updateMany({
        where: { id: r.id, status: "DRAFT", created_by: r.created_by },
        data: { ...m.given, given: { ...given }, notes: m.notes, due_date: m.due_date ? parseDay(m.due_date) : null, planned_media: m.planned_media, created_by: m.person!.id },
      });
      if (!done.count) return fail(res, 409, "This Recce was just submitted or changed. Reload and look again.");
      const label = clientLabel(r.client_name, r.client?.short_name);
      const link = `/field/recce/${r.id}`;
      const told = moved
        ? [
            notifyUser(m.person!.id, "New Recce to do", newTask(m.given, label, m.due_date), "info", null, link),
            notifyUser(r.created_by, "Recce given to someone else", `${r.store_name}, ${r.area_name} for ${label} is no longer yours to do.`, "info", null, "/field/recce"),
          ]
        : [notifyUser(r.created_by, "Recce details changed", newTask(m.given, label, m.due_date), "info", null, link)];
      await Promise.all(told.map((t) => t.catch(() => undefined)));
    }
    res.json({ ok: true });
  } catch (err) {
    serverError(res, "change task", err);
  }
}

/** Takes back a Recce given out and not submitted, with any photos already added (owner, 2026-12-27). */
export async function cancelTask(req: Request, res: Response) {
  try {
    const r = await givenDraft(req, res);
    if (!r) return;
    await deleteRecce(r.id);
    await notifyUser(r.created_by, "Recce cancelled", `${r.store_name}, ${r.area_name} for ${clientLabel(r.client_name, r.client?.short_name)}. You need not do it.`, "info", null, "/field/recce").catch(() => undefined);
    res.json({ ok: true });
  } catch (err) {
    serverError(res, "cancel task", err);
  }
}

/**
 * The client's stores from earlier Recces, the newest details of each, so that picking one fills
 * in the form (owner, 2026-12-27). A paster's own unsubmitted drafts are left out.
 */
export async function clientStores(req: Request, res: Response) {
  const clientId = idOf(req.query.client_id);
  if (!clientId) return fail(res, 400, "Pick the client first.");
  try {
    const client = await prisma.client.findFirst({ where: { AND: [{ id: clientId }, quotableClients(actor(req))] }, select: { id: true } });
    if (!client) return fail(res, 404, "Client not found.");
    const rows = await prisma.recce.findMany({
      where: { client_id: client.id, store_name: { not: "" }, OR: [{ status: "SUBMITTED" }, { assigned_by: { not: null } }] },
      orderBy: { updated_at: "desc" },
      take: 2000,
      select: { store_name: true, area_name: true, address: true, manager_name: true, manager_phone: true, lat: true, lng: true },
    });
    const seen = new Map<string, { store_name: string; area_name: string; address: string; manager_name: string; manager_phone: string }>();
    for (const r of rows) {
      const k = `${nameKey(r.store_name)}|${nameKey(r.area_name)}`;
      const s = seen.get(k) ?? { store_name: r.store_name, area_name: r.area_name, address: "", manager_name: "", manager_phone: "" };
      s.address ||= r.address ?? (r.lat != null && r.lng != null ? `https://www.google.com/maps?q=${r.lat},${r.lng}` : "");
      // The name and the number go together: never one manager's name with another's phone.
      if (!s.manager_name && !s.manager_phone) {
        s.manager_name = r.manager_name ?? "";
        s.manager_phone = r.manager_phone ?? "";
      }
      seen.set(k, s);
    }
    res.json({ stores: [...seen.values()].slice(0, 500).sort((x, y) => x.store_name.localeCompare(y.store_name)) });
  } catch (err) {
    serverError(res, "client stores", err);
  }
}
