/**
 * Client requests and complaints (owner, 2026-12-27).
 *
 * The client (first half) sends them from their own login, talks on them, and may reopen one for
 * 7 days after we resolve it. They see no staff name and no amount.
 *
 * Our side (second half): the CSM corrects its details, accepts it, marking a repair free or
 * chargeable, and makes its Recce, quotation or order from it. A Recce or estimation request needs
 * no accepting first (2026-12-31). Only the Admin declines one; a CSM asks them to. A
 * complaint is the Super Admin's alone, and their first answer counts as taking it up.
 */
import { clientCsms } from "../utils/client-owner";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { ClientTicket, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { getSetting, setSetting } from "../utils/app-settings";
import { objectStore } from "../utils/object-store";
import { jpegSize } from "../utils/recce";
import { holdsRole, withRole } from "../utils/roles";
import {
  COMPLAINT_LABEL,
  KIND_LABEL,
  MAX_TICKET_PHOTOS,
  NO_CSM,
  OPEN_TICKET,
  REOPEN_MS,
  REQUEST_KINDS,
  TicketRefused,
  acceptsItself,
  addTicketEvent,
  adminIds,
  csmsOf,
  handlersOf,
  isLate,
  isOpenTicket,
  limitHours,
  lockTicket,
  nextTicketNo,
  ticketLink,
  ticketScope,
  workableRequest,
} from "../utils/client-tickets";
import { notifyUser } from "../services/notifications.service";
import { clientOf } from "./client-billing.controller";
import { orderStage } from "./client-portal.controller";
import { activeAreas, findArea, surveyors } from "./recce.controller";

const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
const failed = (res: Response, where: string, err: unknown) => {
  if (err instanceof TicketRefused) return fail(res, err.status, err.message);
  console.error(`[client-tickets] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};
const idOf = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
};
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Check the details.";
const blankToNull = (v: unknown) => (typeof v === "string" && !v.trim() ? null : v);
const optional = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullish()).transform((v) => v ?? null);
const PHONE_RE = /^[+\d][\d\s-]{5,18}$/;
const phone = optional(20).refine((v) => !v || PHONE_RE.test(v), "Enter a valid phone number.");
const short = (s: string) => (s.length > 120 ? `${s.slice(0, 117)}…` : s);
const word = (t: { kind: string }) => (t.kind === "COMPLAINT" ? "Complaint" : "Request");

async function tell(who: number[], by: number, title: string, body: string, tone: string, t: Pick<ClientTicket, "id" | "kind">) {
  await Promise.all([...new Set(who)].filter((id) => id !== by).map((id) => notifyUser(id, title, body, tone, null, ticketLink(t)).catch(() => undefined)));
}
async function tellClient(t: Pick<ClientTicket, "id" | "kind" | "client_id">, by: number, title: string, body: string, tone = "info") {
  const logins = await prisma.user.findMany({ where: { role: "CLIENT", client_id: t.client_id, is_active: true, deleted_at: null }, select: { id: true } });
  await tell(logins.map((u) => u.id), by, title, body, tone, t);
}

const DETAIL = {
  client: { select: { id: true, name: true, short_name: true } },
  creator: { select: { name: true, phone: true } },
  aboutOrder: { select: { id: true, order_no: true } },
  photos: { select: { id: true }, orderBy: { id: "asc" } },
  messages: { orderBy: { id: "asc" } },
  events: { orderBy: { id: "asc" }, include: { actor: { select: { name: true } } } },
  recces: { orderBy: { id: "asc" }, select: { id: true, recce_no: true, status: true, store_name: true, submitted_at: true, creator: { select: { name: true } } } },
  quotations: { orderBy: { id: "asc" }, select: { id: true, quote_no: true, revision: true, status: true } },
  orders: { orderBy: { id: "asc" }, select: { id: true, order_no: true, status: true, cancelled_at: true, stores: { select: { installed_at: true } } } },
} satisfies Prisma.ClientTicketInclude;
type Full = Prisma.ClientTicketGetPayload<{ include: typeof DETAIL }>;

/** What both sides are shown. */
const common = (t: Full) => ({
  id: t.id,
  ticket_no: t.ticket_no,
  kind: t.kind,
  kind_label: KIND_LABEL[t.kind],
  complaint_label: t.complaint_type ? COMPLAINT_LABEL[t.complaint_type] : null,
  status: t.status,
  order: t.aboutOrder,
  store_name: t.store_name,
  area_name: t.area_name,
  address: t.address,
  lat: t.lat,
  lng: t.lng,
  contact_name: t.contact_name,
  contact_phone: t.contact_phone,
  description: t.description,
  chargeable: t.chargeable,
  created_at: t.created_at,
  closed_at: t.closed_at,
  close_note: t.close_note,
  photos: t.photos.map((p) => p.id),
  orders: t.orders.map((o) => ({ id: o.id, order_no: o.order_no, stage: orderStage(o) })),
});

/* ================================================================== the client */

const mayReopen = (t: Pick<ClientTicket, "status" | "closed_at">) => t.status === "RESOLVED" && !!t.closed_at && Date.now() - +t.closed_at <= REOPEN_MS;

function clientView(t: Full) {
  return {
    ...common(t),
    // The client knows us as the company, not by the names of staff.
    messages: t.messages.map((m) => ({ id: m.id, mine: m.from_client, author: m.from_client ? m.author_name : "Sai Balaji Digitals", body: m.body, at: m.created_at })),
    history: t.events.filter((e) => e.for_client).map((e) => ({ id: e.id, text: e.text, at: e.created_at })),
    visits: t.recces.map((r) => ({ id: r.id, store_name: r.store_name, done: r.status === "SUBMITTED" })),
    // A draft is not the client's to see, and no amount ever is.
    quotations: t.quotations.filter((q) => q.status !== "DRAFT").map((q) => ({ id: q.id, quote_no: q.quote_no, revision: q.revision })),
    can: {
      message: isOpenTicket(t.status),
      add_photo: isOpenTicket(t.status) && t.photos.length < MAX_TICKET_PHOTOS,
      cancel: t.status === "OPEN",
      reopen: mayReopen(t),
    },
  };
}

/** This login's client; refused when it has none. */
async function mine(req: Request) {
  const client = await clientOf(req);
  if (!client) throw new TicketRefused(409, "This login is not linked to a company yet. Ask Sai Balaji Digitals to link it.");
  return client;
}

async function sendMine(req: Request, res: Response, id: number, status = 200) {
  const client = await mine(req);
  const t = await prisma.clientTicket.findFirst({ where: { id, client_id: client.id }, include: DETAIL });
  return t ? res.status(status).json(clientView(t)) : fail(res, 404, "Request not found.");
}

const listQuery = z.object({
  type: z.enum(["request", "complaint"]).default("request"),
  state: z.enum(["open", "closed", "all"]).default("open"),
  q: z.string().trim().max(100).default(""),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
const PAGE = 25;
const listWhere = (f: z.infer<typeof listQuery>): Prisma.ClientTicketWhereInput => {
  const has = { contains: f.q, mode: "insensitive" as const };
  return {
    kind: f.type === "complaint" ? "COMPLAINT" : { not: "COMPLAINT" },
    ...(f.state === "all" ? {} : { status: f.state === "open" ? { in: OPEN_TICKET } : { notIn: OPEN_TICKET } }),
    ...(f.q ? { OR: [{ ticket_no: has }, { store_name: has }, { area_name: has }, { description: has }, { aboutOrder: { order_no: has } }, { client: { OR: [{ name: has }, { short_name: has }] } }] } : {}),
  };
};
const ROW = {
  client: { select: { id: true, name: true, short_name: true, ...clientCsms } },
  csm: { select: { name: true, is_active: true } },
  aboutOrder: { select: { id: true, order_no: true } },
} satisfies Prisma.ClientTicketInclude;
type Row = Prisma.ClientTicketGetPayload<{ include: typeof ROW }>;
const rowView = (t: Row) => ({
  id: t.id,
  ticket_no: t.ticket_no,
  kind: t.kind,
  kind_label: KIND_LABEL[t.kind],
  complaint_label: t.complaint_type ? COMPLAINT_LABEL[t.complaint_type] : null,
  status: t.status,
  store_name: t.store_name,
  area_name: t.area_name,
  description: t.description,
  order_no: t.aboutOrder?.order_no ?? null,
  chargeable: t.chargeable,
  created_at: t.created_at,
  closed_at: t.closed_at,
});
async function page(scope: Prisma.ClientTicketWhereInput, f: z.infer<typeof listQuery>) {
  const where = { AND: [scope, listWhere(f)] };
  const [total, rows] = await Promise.all([
    prisma.clientTicket.count({ where }),
    // Waiting ones first, then the newest.
    prisma.clientTicket.findMany({ where, include: ROW, orderBy: [{ status: "asc" }, { id: "desc" }], skip: (f.page - 1) * PAGE, take: PAGE }),
  ]);
  return { total, page: f.page, pages: Math.max(1, Math.ceil(total / PAGE)), rows };
}

export async function myTickets(req: Request, res: Response) {
  const f = listQuery.safeParse(req.query);
  if (!f.success) return fail(res, 400, "Invalid filters.");
  try {
    const client = await mine(req);
    const { rows, ...rest } = await page({ client_id: client.id }, f.data);
    res.json({ ...rest, tickets: rows.map(rowView) });
  } catch (err) {
    failed(res, "my list", err);
  }
}

/** The client's orders to pick from, newest first, with their stores, and the areas we work in. */
export async function myTicketOptions(req: Request, res: Response) {
  try {
    const client = await mine(req);
    const [orders, areas] = await Promise.all([
      prisma.order.findMany({
        where: { client_id: client.id, merged_into_id: null },
        orderBy: [{ date: "desc" }, { id: "desc" }],
        take: 300,
        select: { id: true, order_no: true, date: true, stores: { orderBy: { s_no: "asc" }, select: { store_name: true, location: true } } },
      }),
      activeAreas(),
    ]);
    res.json({ orders, areas: areas.map((a) => a.name), complaint_types: Object.entries(COMPLAINT_LABEL).map(([value, label]) => ({ value, label })) });
  } catch (err) {
    failed(res, "my options", err);
  }
}

/** Where the work is and who to meet there: given by the client, and corrected by the CSM. */
const place = {
  store_name: optional(120),
  area_name: optional(80),
  address: optional(300),
  contact_name: optional(80),
  contact_phone: phone,
};
/** An area in Locations takes its name there; any other stays as the client typed it. */
const listedArea = async (name: string | null) => (name ? (findArea(await activeAreas(), name)?.name ?? name) : null);

const createBody = z
  .object({
    ...place,
    lat: z.number().min(-90).max(90).nullish(),
    lng: z.number().min(-180).max(180).nullish(),
    kind: z.enum([...REQUEST_KINDS, "COMPLAINT"], { errorMap: () => ({ message: "Pick what you need." }) }),
    complaint_type: z.enum(["QUALITY", "DELAY", "STAFF", "BILLING", "OTHER"]).nullish(),
    order_id: z.number().int().positive().nullish(),
    description: z.string().trim().min(5, "Describe it in a few words.").max(2000),
  })
  .superRefine((b, ctx) => {
    if (b.kind === "COMPLAINT" && !b.complaint_type) ctx.addIssue({ code: "custom", path: ["complaint_type"], message: "Pick what the complaint is about." });
    if (b.kind !== "COMPLAINT" && !b.store_name) ctx.addIssue({ code: "custom", path: ["store_name"], message: "Enter the store name." });
    if (b.kind === "RECCE" && !b.area_name) ctx.addIssue({ code: "custom", path: ["area_name"], message: "Pick the area we should visit." });
    if ((b.lat == null) !== (b.lng == null)) ctx.addIssue({ code: "custom", path: ["lat"], message: "The map location is not complete. Take it again." });
  });

export async function createTicket(req: Request, res: Response) {
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const { order_id, complaint_type, ...b } = parsed.data;
  const me = req.user!;
  try {
    const client = await mine(req);
    if (order_id && !(await prisma.order.count({ where: { id: order_id, client_id: client.id, merged_into_id: null } }))) return fail(res, 400, "Pick one of your own orders.");
    const area_name = await listedArea(b.area_name);
    const t = await prisma.$transaction(async (tx) => {
      const made = await tx.clientTicket.create({
        data: { ...b, area_name, ticket_no: await nextTicketNo(tx, b.kind), complaint_type: b.kind === "COMPLAINT" ? complaint_type : null, about_order_id: order_id ?? null, client_id: client.id, created_by: me.id },
      });
      await addTicketEvent(tx, made.id, `${word(made)} sent`, me.id);
      return made;
    });
    const what = t.complaint_type ? COMPLAINT_LABEL[t.complaint_type] : [KIND_LABEL[t.kind], t.store_name, t.area_name].filter(Boolean).join(", ");
    await tell(await handlersOf(t), me.id, `New ${word(t).toLowerCase()}: ${t.ticket_no}`, `${client.name}. ${what}: ${short(t.description)}`, "info", t);
    return sendMine(req, res, t.id, 201);
  } catch (err) {
    failed(res, "create", err);
  }
}

export async function myTicket(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid request.");
  try {
    return await sendMine(req, res, id);
  } catch (err) {
    failed(res, "my ticket", err);
  }
}

/** One JPEG as raw bytes; the phone shrinks it first. */
export async function addTicketPhoto(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid request.");
  const data = req.body as Buffer;
  if (!Buffer.isBuffer(data) || !data.length || !jpegSize(data)) return fail(res, 400, "The photo could not be read. Try another one.");
  let key: string | null = null;
  try {
    const client = await mine(req);
    if (!(await prisma.clientTicket.count({ where: { id, client_id: client.id } }))) return fail(res, 404, "Request not found.");
    if (objectStore) {
      const at = `client-requests/${id}/${randomUUID()}.jpg`;
      await objectStore.put(at, data, "image/jpeg");
      key = at;
    }
    await prisma.$transaction(async (tx) => {
      const t = await lockTicket(tx, id, { client_id: client.id });
      if (!isOpenTicket(t.status)) throw new TicketRefused(409, `This ${word(t).toLowerCase()} is closed.`);
      if ((await tx.clientTicketPhoto.count({ where: { ticket_id: id } })) >= MAX_TICKET_PHOTOS) throw new TicketRefused(409, `Up to ${MAX_TICKET_PHOTOS} photos can be added.`);
      await tx.clientTicketPhoto.create({ data: { ticket_id: id, storage: key ? "r2" : "db", storage_key: key, data: key ? null : data, size_bytes: data.length } });
    });
    return await sendMine(req, res, id, 201);
  } catch (err) {
    // Stored but not saved on the request: nothing points at the file.
    if (key && objectStore && !(await prisma.clientTicketPhoto.count({ where: { storage_key: key } }).catch(() => 1))) await objectStore.remove(key).catch(() => undefined);
    failed(res, "photo", err);
  }
}

async function sendPhoto(res: Response, scope: Prisma.ClientTicketWhereInput, req: Request) {
  const id = idOf(req.params.id);
  const photoId = idOf(req.params.photoId);
  if (!id || !photoId) return fail(res, 400, "Invalid photo.");
  const p = await prisma.clientTicketPhoto.findFirst({ where: { id: photoId, ticket_id: id, ticket: scope } });
  const data = !p ? null : p.storage === "r2" ? (p.storage_key && objectStore ? await objectStore.get(p.storage_key) : null) : p.data;
  if (!data) return fail(res, 404, "Photo not found.");
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=86400");
  return res.send(Buffer.from(data));
}

export async function myTicketPhoto(req: Request, res: Response) {
  try {
    return await sendPhoto(res, { client_id: (await mine(req)).id }, req);
  } catch (err) {
    failed(res, "my photo", err);
  }
}

const messageBody = z.object({ body: z.string().trim().min(1, "Write a message.").max(2000) });
const reasonBody = z.object({ reason: z.string().trim().min(3, "Write the reason.").max(1000) });
const noteBody = z.object({ note: z.string().trim().min(3, "Write what was done.").max(1000) });

export async function myTicketMessage(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = messageBody.safeParse(req.body);
  if (!id) return fail(res, 400, "Invalid request.");
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const me = req.user!;
  try {
    const client = await mine(req);
    const t = await prisma.$transaction(async (tx) => {
      const t = await lockTicket(tx, id, { client_id: client.id });
      if (!isOpenTicket(t.status)) throw new TicketRefused(409, `This ${word(t).toLowerCase()} is closed.`);
      await tx.clientTicketMessage.create({ data: { ticket_id: id, author_id: me.id, author_name: me.name, from_client: true, body: parsed.data.body } });
      return t;
    });
    await tell(await handlersOf(t), me.id, `Message on ${t.ticket_no}`, `${client.name}: ${short(parsed.data.body)}`, "info", t);
    return await sendMine(req, res, id, 201);
  } catch (err) {
    failed(res, "my message", err);
  }
}

export async function cancelTicket(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid request.");
  const me = req.user!;
  try {
    const client = await mine(req);
    const t = await prisma.$transaction(async (tx) => {
      const t = await lockTicket(tx, id, { client_id: client.id });
      if (t.status !== "OPEN") throw new TicketRefused(409, "Work on it has started, so it can no longer be cancelled. Send a message instead.");
      await addTicketEvent(tx, id, "Cancelled by the client", me.id);
      return tx.clientTicket.update({ where: { id }, data: { status: "CANCELLED", closed_at: new Date(), decline_asked_at: null, decline_ask_reason: null } });
    });
    await tell(await handlersOf(t), me.id, `${word(t)} cancelled: ${t.ticket_no}`, `${client.name} cancelled it. Nothing more to do.`, "info", t);
    return await sendMine(req, res, id);
  } catch (err) {
    failed(res, "cancel", err);
  }
}

export async function reopenTicket(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = reasonBody.safeParse(req.body);
  if (!id) return fail(res, 400, "Invalid request.");
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const me = req.user!;
  try {
    const client = await mine(req);
    const t = await prisma.$transaction(async (tx) => {
      const t = await lockTicket(tx, id, { client_id: client.id });
      if (!mayReopen(t)) throw new TicketRefused(409, t.status === "RESOLVED" ? "It can be reopened for 7 days only. Send a new one." : "Only a resolved one can be reopened.");
      await addTicketEvent(tx, id, `Reopened: ${parsed.data.reason}`, me.id);
      // It waits again as a new one does: accepted afresh, with the full time.
      return tx.clientTicket.update({
        where: { id },
        data: { status: "OPEN", waiting_since: new Date(), accepted_at: null, late_alerted_at: null, chargeable: null, closed_at: null, close_note: null },
      });
    });
    await tell(await handlersOf(t), me.id, `${word(t)} reopened: ${t.ticket_no}`, `${client.name}: ${short(parsed.data.reason)}`, "warning", t);
    return await sendMine(req, res, id);
  } catch (err) {
    failed(res, "reopen", err);
  }
}

/* ================================================================== our side */

type Me = Express.Request["user"];

async function officeView(t: Full, me: NonNullable<Me>) {
  const complaint = t.kind === "COMPLAINT";
  const csms = complaint ? [] : await csmsOf(t);
  const limits = await getSetting("client_ticket_limits");
  const open = isOpenTicket(t.status);
  // ticketScope let them open it, so only the view-only Operations Head may not act.
  const act = !me.view_only;
  const admin = act && me.role === "ADMIN";
  const working = act && !complaint && (t.status === "IN_PROGRESS" || (t.status === "OPEN" && acceptsItself(t.kind)));
  return {
    ...common(t),
    client: { id: t.client.id, name: t.client.name },
    sent_by: { name: t.creator.name, phone: t.creator.phone },
    csms: csms.map((c) => c.name),
    late: isLate(t, limits),
    limit_hours: limitHours(t.kind, limits),
    decline_ask: t.decline_asked_at ? { at: t.decline_asked_at, reason: t.decline_ask_reason } : null,
    messages: t.messages.map((m) => ({ id: m.id, mine: m.author_id === me.id, from_client: m.from_client, author: m.author_name, body: m.body, at: m.created_at })),
    history: t.events.map((e) => ({ id: e.id, text: e.text, at: e.created_at, by: e.actor?.name ?? null, for_client: e.for_client })),
    recces: t.recces.map((r) => ({ id: r.id, recce_no: r.recce_no, status: r.status, store_name: r.store_name, by: r.creator.name })),
    quotations: t.quotations,
    can: {
      message: act && open,
      edit: act && !complaint && open,
      accept: act && !complaint && t.status === "OPEN",
      resolve: act && (complaint ? open : t.status === "IN_PROGRESS"),
      ask_decline: act && !complaint && me.role === "CSM" && open && !t.decline_asked_at,
      decline: admin && !complaint && open,
      keep: admin && !complaint && open && !!t.decline_asked_at,
      assign: admin && !complaint && open && (!csms.length || (!!t.csm_user_id && csms.every((c) => c.id === t.csm_user_id))),
      recce: working,
      quote: working,
      order: working && me.role === "CSM",
    },
  };
}

async function sendOffice(req: Request, res: Response, id: number, status = 200) {
  const t = await prisma.clientTicket.findFirst({ where: { AND: [{ id }, ticketScope(req.user!)] }, include: DETAIL });
  return t ? res.status(status).json(await officeView(t, req.user!)) : fail(res, 404, "Request not found.");
}

export async function listTickets(req: Request, res: Response) {
  const f = listQuery.safeParse(req.query);
  if (!f.success) return fail(res, 400, "Invalid filters.");
  try {
    const limits = await getSetting("client_ticket_limits");
    const { rows, ...rest } = await page(ticketScope(req.user!), f.data);
    res.json({
      ...rest,
      tickets: rows.map((t) => ({
        ...rowView(t),
        client: { id: t.client.id, name: t.client.name },
        csm: [...t.client.branchCsms.map((r) => r.csmUser), t.csm].find((u) => u?.is_active)?.name ?? null,
        late: isLate(t, limits),
        decline_asked: !!t.decline_asked_at,
      })),
    });
  } catch (err) {
    failed(res, "list", err);
  }
}

/** The menu's badges: what waits for this person to act. */
export async function ticketCounts(req: Request, res: Response) {
  const me = req.user!;
  try {
    const scope = ticketScope(me);
    const waits: Prisma.ClientTicketWhereInput =
      me.role === "CSM" ? { status: "OPEN" } : { status: { in: OPEN_TICKET }, OR: [{ decline_asked_at: { not: null } }, { status: "OPEN", ...NO_CSM }] };
    const [requests, complaints] = me.view_only
      ? [0, 0]
      : await Promise.all([
          prisma.clientTicket.count({ where: { AND: [scope, { kind: { not: "COMPLAINT" } }, waits] } }),
          prisma.clientTicket.count({ where: { AND: [scope, { kind: "COMPLAINT", status: "OPEN" }] } }),
        ]);
    res.json({ requests, complaints });
  } catch (err) {
    failed(res, "counts", err);
  }
}

/** Pick-lists for giving a request to a CSM and for its Recce. */
export async function ticketOptions(_req: Request, res: Response) {
  try {
    const [csms, areas, people] = await Promise.all([
      prisma.user.findMany({ where: { ...withRole("CSM"), is_active: true, deleted_at: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      activeAreas(),
      surveyors(),
    ]);
    res.json({ csms, areas: areas.map((a) => a.name), surveyors: people.map((p) => ({ id: p.id, name: p.name, username: p.username })) });
  } catch (err) {
    failed(res, "options", err);
  }
}

export async function getTicket(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid request.");
  try {
    return await sendOffice(req, res, id);
  } catch (err) {
    failed(res, "get", err);
  }
}

export async function ticketPhoto(req: Request, res: Response) {
  try {
    return await sendPhoto(res, ticketScope(req.user!), req);
  } catch (err) {
    failed(res, "office photo", err);
  }
}

/** One step on a request or complaint this person may open: checked and saved under its lock. */
const step =
  <S extends z.ZodTypeAny>(where: string, schema: S, run: (tx: Prisma.TransactionClient, t: ClientTicket, body: z.infer<S>, me: NonNullable<Me>) => Promise<ClientTicket>, after: (t: ClientTicket, body: z.infer<S>, me: NonNullable<Me>) => Promise<void>) =>
  async (req: Request, res: Response) => {
    const id = idOf(req.params.id);
    const parsed = schema.safeParse(req.body ?? {});
    if (!id) return fail(res, 400, "Invalid request.");
    if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
    const me = req.user!;
    try {
      const t = await prisma.$transaction(async (tx) => {
        const t = await lockTicket(tx, id, ticketScope(me));
        if (!isOpenTicket(t.status)) throw new TicketRefused(409, `${t.ticket_no} is already closed.`);
        return run(tx, t, parsed.data, me);
      });
      await after(t, parsed.data, me);
      return await sendOffice(req, res, id);
    } catch (err) {
      failed(res, where, err);
    }
  };
const requestOnly = (t: ClientTicket) => {
  if (t.kind === "COMPLAINT") throw new TicketRefused(409, "This cannot be done on a complaint.");
};

const DETAIL_WORDS = { store_name: "store name", area_name: "area", address: "address", contact_name: "contact person", contact_phone: "contact number", description: "work asked for" } as const;

/** The CSM corrects what the client sent (owner, 2026-12-31). Their history names the details that changed. */
export const editTicket = step(
  "edit",
  z.object({ ...place, store_name: z.string().trim().min(1, "Enter the store name.").max(120), description: z.string().trim().min(5, "Describe it in a few words.").max(2000) }),
  async (tx, t, b, me) => {
    requestOnly(t);
    if (t.kind === "RECCE" && !b.area_name) throw new TicketRefused(400, "Pick the area to visit.");
    const data = { ...b, area_name: await listedArea(b.area_name) };
    const changed = (Object.keys(DETAIL_WORDS) as (keyof typeof DETAIL_WORDS)[]).filter((k) => data[k] !== t[k]);
    if (!changed.length) return t;
    await addTicketEvent(tx, t.id, `Details corrected: ${changed.map((k) => DETAIL_WORDS[k]).join(", ")}`, me.id);
    // What was there before stays on our side's history.
    await addTicketEvent(tx, t.id, `Before: ${changed.map((k) => `${DETAIL_WORDS[k]}: ${t[k] ?? "empty"}`).join("; ")}`, me.id, false);
    return tx.clientTicket.update({ where: { id: t.id }, data });
  },
  async () => undefined,
);

export const acceptTicket = step(
  "accept",
  z.object({ chargeable: z.boolean().nullish() }),
  async (tx, t, b, me) => {
    requestOnly(t);
    if (t.status !== "OPEN") throw new TicketRefused(409, `${t.ticket_no} is already accepted.`);
    if (t.kind === "REPAIR" && b.chargeable == null) throw new TicketRefused(400, "Pick whether the repair is free or chargeable.");
    const chargeable = t.kind === "REPAIR" ? b.chargeable! : null;
    await addTicketEvent(tx, t.id, `Request accepted${chargeable == null ? "" : chargeable ? ". This repair is chargeable" : ". This repair is free"}`, me.id);
    return tx.clientTicket.update({ where: { id: t.id }, data: { status: "IN_PROGRESS", accepted_at: new Date(), chargeable, decline_asked_at: null, decline_ask_reason: null } });
  },
  (t, _b, me) =>
    tellClient(t, me.id, `Request accepted: ${t.ticket_no}`, `We are working on your request${t.chargeable == null ? "" : t.chargeable ? ". This repair is chargeable" : ". This repair is free"}.`, "success"),
);

export const officeMessage = step(
  "message",
  messageBody,
  async (tx, t, b, me) => {
    await tx.clientTicketMessage.create({ data: { ticket_id: t.id, author_id: me.id, author_name: me.name, from_client: false, body: b.body } });
    if (t.kind !== "COMPLAINT" || t.status !== "OPEN") return t;
    // The first answer to a complaint is what its time limit waits for.
    await addTicketEvent(tx, t.id, "Complaint answered", me.id);
    return tx.clientTicket.update({ where: { id: t.id }, data: { status: "IN_PROGRESS", accepted_at: new Date() } });
  },
  (t, b, me) => tellClient(t, me.id, `Message on ${t.ticket_no}`, short(b.body)),
);

export const resolveTicket = step(
  "resolve",
  noteBody,
  async (tx, t, b, me) => {
    if (t.kind !== "COMPLAINT" && t.status !== "IN_PROGRESS") throw new TicketRefused(409, "Accept the request first.");
    await addTicketEvent(tx, t.id, `Resolved: ${b.note}`, me.id);
    return tx.clientTicket.update({
      where: { id: t.id },
      data: { status: "RESOLVED", closed_at: new Date(), close_note: b.note, accepted_at: t.accepted_at ?? new Date(), decline_asked_at: null, decline_ask_reason: null },
    });
  },
  (t, b, me) => tellClient(t, me.id, `${word(t)} resolved: ${t.ticket_no}`, `${short(b.note)} You can reopen it within 7 days if something is not right.`, "success"),
);

export const askDecline = step(
  "ask decline",
  reasonBody,
  async (tx, t, b, me) => {
    requestOnly(t);
    if (t.decline_asked_at) throw new TicketRefused(409, "The Admin has already been asked.");
    await addTicketEvent(tx, t.id, `Asked the Admin to decline it: ${b.reason}`, me.id, false);
    return tx.clientTicket.update({ where: { id: t.id }, data: { decline_asked_at: new Date(), decline_ask_reason: b.reason } });
  },
  async (t, b, me) => tell(await adminIds(), me.id, `Decline request ${t.ticket_no}?`, `${me.name} asks you to decline it: ${short(b.reason)}`, "warning", t),
);

export const declineTicket = step(
  "decline",
  reasonBody,
  async (tx, t, b, me) => {
    requestOnly(t);
    await addTicketEvent(tx, t.id, `Declined: ${b.reason}`, me.id);
    return tx.clientTicket.update({ where: { id: t.id }, data: { status: "DECLINED", closed_at: new Date(), close_note: b.reason, decline_asked_at: null, decline_ask_reason: null } });
  },
  async (t, b, me) => {
    await tellClient(t, me.id, `Request declined: ${t.ticket_no}`, short(b.reason), "warning");
    await tell((await csmsOf(t)).map((c) => c.id), me.id, `Request declined: ${t.ticket_no}`, `The client was told: ${short(b.reason)}`, "info", t);
  },
);

/** The Admin says no to declining it: the CSM goes on with it. */
export const keepTicket = step(
  "keep",
  reasonBody,
  async (tx, t, b, me) => {
    if (!t.decline_asked_at) throw new TicketRefused(409, "Nobody has asked to decline it.");
    await addTicketEvent(tx, t.id, `Not declined, go on with it: ${b.reason}`, me.id, false);
    return tx.clientTicket.update({ where: { id: t.id }, data: { decline_asked_at: null, decline_ask_reason: null } });
  },
  async (t, b, me) => tell((await csmsOf(t)).map((c) => c.id), me.id, `Go on with request ${t.ticket_no}`, `The Admin did not decline it: ${short(b.reason)}`, "warning", t),
);

/** For a client with no CSM of its own. The client itself stays without one. */
export const assignTicket = step(
  "assign",
  z.object({ csm_user_id: z.number({ required_error: "Pick a CSM." }).int().positive() }),
  async (tx, t, b, me) => {
    requestOnly(t);
    if ((await csmsOf({ ...t, csm_user_id: null }, tx)).length) throw new TicketRefused(409, "This client has its own CSM. Change them in Master Library.");
    const csm = await tx.user.findUnique({ where: { id: b.csm_user_id }, select: { id: true, name: true, role: true, extra_roles: true, is_active: true } });
    if (!csm?.is_active || !holdsRole(csm, "CSM")) throw new TicketRefused(400, "Pick an active CSM.");
    await addTicketEvent(tx, t.id, `Given to ${csm.name}`, me.id, false);
    return tx.clientTicket.update({ where: { id: t.id }, data: { csm_user_id: csm.id } });
  },
  (t, _b, me) => tell([t.csm_user_id!], me.id, `New request: ${t.ticket_no}`, `${[KIND_LABEL[t.kind], t.store_name, t.area_name].filter(Boolean).join(", ")}: ${short(t.description)}`, "info", t),
);

const recceBody = z.object({
  paster_id: z.number({ required_error: "Pick a Paster or Helper.", invalid_type_error: "Pick a Paster or Helper." }).int().positive(),
  store_name: z.string().trim().min(1, "Enter the store name.").max(120),
  area_name: z.string().trim().min(1, "Pick the area.").max(80),
  address: optional(300),
  manager_name: optional(80),
  manager_phone: phone,
  notes: optional(1000),
});

/** Gives a Recce for the request to a Paster or Helper. */
export async function ticketRecce(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = recceBody.safeParse(req.body);
  if (!id) return fail(res, 400, "Invalid request.");
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const { paster_id, notes, ...b } = parsed.data;
  const me = req.user!;
  try {
    const [areas, people] = await Promise.all([activeAreas(), surveyors()]);
    const area = findArea(areas, b.area_name);
    if (!area) return fail(res, 400, `"${b.area_name}" is not in Locations. Pick the area from the list.`);
    const person = people.find((p) => p.id === paster_id);
    if (!person) return fail(res, 400, "Pick an active Paster or Helper.");
    const given = { ...b, area_name: area.name };
    const { t, recce, client } = await prisma.$transaction(async (tx) => {
      const t = await workableRequest(tx, id, me);
      const client = await tx.client.findUniqueOrThrow({ where: { id: t.client_id }, select: { name: true } });
      const recce = await tx.recce.create({ data: { ...given, given, notes, created_by: person.id, assigned_by: me.id, client_id: t.client_id, client_name: client.name, request_id: id } });
      await addTicketEvent(tx, id, `Site visit arranged for ${b.store_name}`, me.id);
      return { t, recce, client };
    });
    await notifyUser(person.id, "New Recce to do", `${b.store_name}, ${area.name} for ${client.name}.`, "info", null, `/field/recce/${recce.id}`).catch(() => undefined);
    await tellClient(t, me.id, `Site visit arranged: ${t.ticket_no}`, `Our team will visit ${b.store_name} for your request.`);
    return await sendOffice(req, res, id, 201);
  } catch (err) {
    failed(res, "recce", err);
  }
}

/* ------------------------------------------------------------------ settings (Admin) */

export async function getTicketSettings(_req: Request, res: Response) {
  try {
    res.json(await getSetting("client_ticket_limits"));
  } catch (err) {
    failed(res, "settings", err);
  }
}

export async function updateTicketSettings(req: Request, res: Response) {
  try {
    const limits = { request_hours: req.body?.request_hours, complaint_hours: req.body?.complaint_hours };
    if (!(await setSetting("client_ticket_limits", limits, req.user!.id))) return fail(res, 400, "Each limit must be a whole number from 1 to 720 hours.");
    res.json(await getSetting("client_ticket_limits"));
  } catch (err) {
    failed(res, "settings", err);
  }
}
