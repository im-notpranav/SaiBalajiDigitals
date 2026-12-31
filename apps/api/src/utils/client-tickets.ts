/**
 * Rules for what clients send from their own login (owner, 2026-12-27): requests (Recce, estimation,
 * repair and service, branding, new signage) go to the client's CSM and backup CSM; complaints are seen on our
 * side by the Super Admin alone. Every read and step must go through ticketScope.
 */
import { csmFilter } from "./csm-cover";
import { backedBy, ownedBy } from "./client-owner";
import type { ClientTicket, ClientTicketKind, ClientTicketStatus, ComplaintType, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import type { SETTINGS } from "./app-settings";
import { withRole } from "./roles";

type Db = Prisma.TransactionClient | typeof prisma;
export type TicketViewer = { id: number; role: string; is_super_admin?: boolean; view_only?: boolean };

/** In the order the client sees them (owner, 2026-12-31). */
export const REQUEST_KINDS = ["RECCE", "ESTIMATION", "REPAIR", "BRANDING", "NEW_SIGNAGE"] as const;
/** Sending the Recce or making the quotation is the answer to these, so it accepts them too (2026-12-31). */
export const acceptsItself = (kind: ClientTicketKind) => kind === "RECCE" || kind === "ESTIMATION";
export const KIND_LABEL: Record<ClientTicketKind, string> = {
  RECCE: "Recce request",
  ESTIMATION: "Estimation request",
  REPAIR: "Repair and service",
  NEW_SIGNAGE: "New signage",
  BRANDING: "Branding",
  COMPLAINT: "Complaint",
};
export const COMPLAINT_LABEL: Record<ComplaintType, string> = {
  QUALITY: "Quality or damage",
  DELAY: "Delay",
  STAFF: "Staff behaviour",
  BILLING: "Billing or payment",
  OTHER: "Others",
};
export const OPEN_TICKET: ClientTicketStatus[] = ["OPEN", "IN_PROGRESS"];
export const isOpenTicket = (s: ClientTicketStatus) => OPEN_TICKET.includes(s);
export const MAX_TICKET_PHOTOS = 5;
/** How long a client may reopen what we resolved. */
export const REOPEN_MS = 7 * 86_400_000;

/** A reason a step is refused, for the person who tried it. */
export class TicketRefused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Which ones a person on our side sees. The Operations Head reads as an Admin who is not super. */
export function ticketScope(u: TicketViewer): Prisma.ClientTicketWhereInput {
  if (u.role === "ADMIN") return u.is_super_admin && !u.view_only ? {} : { kind: { not: "COMPLAINT" } };
  if (u.role === "CSM")
    return {
      kind: { not: "COMPLAINT" },
      OR: [{ csm_user_id: csmFilter(u.id) }, { client: ownedBy(u.id) }, { client: backedBy(u.id) }],
    };
  return { id: -1 };
}

/** REQ0001 or CMP0001, each in one series. */
export async function nextTicketNo(tx: Prisma.TransactionClient, kind: ClientTicketKind): Promise<string> {
  const prefix = kind === "COMPLAINT" ? "CMP" : "REQ";
  const rows = await tx.$queryRaw<{ last_number: number }[]>`
    INSERT INTO "ClientTicketSequence" ("prefix", "last_number") VALUES (${prefix}, 1)
    ON CONFLICT ("prefix") DO UPDATE SET "last_number" = "ClientTicketSequence"."last_number" + 1
    RETURNING "last_number"`;
  return `${prefix}${String(rows[0]!.last_number).padStart(4, "0")}`;
}

/** Holds the row until the transaction ends, so two people cannot move it at once. */
export async function lockTicket(tx: Prisma.TransactionClient, id: number, scope: Prisma.ClientTicketWhereInput): Promise<ClientTicket> {
  await tx.$queryRaw`SELECT id FROM "ClientTicket" WHERE id = ${id} FOR UPDATE`;
  const t = await tx.clientTicket.findFirst({ where: { AND: [{ id }, scope] } });
  if (!t) throw new TicketRefused(404, "Request not found.");
  return t;
}

/** `forClient` false keeps a step to our side. The client reads the rest, so name no staff in it. */
export const addTicketEvent = (tx: Prisma.TransactionClient, ticketId: number, text: string, actorId: number | null, forClient = true) =>
  tx.clientTicketEvent.create({ data: { ticket_id: ticketId, text, actor_id: actorId, for_client: forClient } });

/**
 * The accepted request a Recce, quotation or order is made for, when it is this person's. Locks it.
 * A Recce or estimation request still waiting is accepted here.
 */
export async function workableRequest(tx: Prisma.TransactionClient, id: number, u: TicketViewer, clientId?: number | null): Promise<ClientTicket> {
  const t = await lockTicket(tx, id, { AND: [ticketScope(u), { kind: { not: "COMPLAINT" } }] });
  if (u.view_only) throw new TicketRefused(403, "You can only view this request.");
  if (t.status === "OPEN" && !acceptsItself(t.kind)) throw new TicketRefused(409, `Accept request ${t.ticket_no} first.`);
  if (!isOpenTicket(t.status)) throw new TicketRefused(409, `Request ${t.ticket_no} is closed.`);
  if (clientId !== undefined && clientId !== t.client_id) throw new TicketRefused(400, `Request ${t.ticket_no} is from another client. Pick the client who sent it.`);
  if (t.status === "OPEN") {
    await addTicketEvent(tx, id, "Request accepted", u.id);
    return tx.clientTicket.update({ where: { id }, data: { status: "IN_PROGRESS", accepted_at: new Date(), decline_asked_at: null, decline_ask_reason: null } });
  }
  return t;
}

/* ------------------------------------------------------------------ who hears of it */

const ids = (rows: { id: number }[]) => rows.map((r) => r.id);
const ACTIVE = { is_active: true, deleted_at: null };

export const adminIds = async (db: Db = prisma) => ids(await db.user.findMany({ where: { ...withRole("ADMIN"), ...ACTIVE }, select: { id: true } }));
export const superAdminIds = async (db: Db = prisma) =>
  ids(await db.user.findMany({ where: { ...withRole("ADMIN"), ...ACTIVE, is_super_admin: true }, select: { id: true } }));

/**
 * The active CSMs of a request: the client's own, its backup, and the one the Admin gave it to. One
 * about an order goes to the client's CSM in that order's branch; any other to its CSM in each.
 */
export async function csmsOf(t: Pick<ClientTicket, "client_id" | "csm_user_id" | "about_order_id">, db: Db = prisma): Promise<{ id: number; name: string }[]> {
  const rows = await db.clientBranchCsm.findMany({ where: { client_id: t.client_id }, orderBy: { branch_id: "asc" } });
  const about = t.about_order_id ? (await db.order.findUnique({ where: { id: t.about_order_id }, select: { branch_id: true } }))?.branch_id : null;
  const theirs = about ? rows.filter((r) => r.branch_id === about) : rows;
  const who = [...theirs.flatMap((r) => [r.csm_user_id, r.backup_csm_user_id]), t.csm_user_id].filter((x): x is number => !!x);
  return who.length ? db.user.findMany({ where: { id: { in: who }, ...ACTIVE }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [];
}

/** Whoever works on it: the Super Admin, or the CSMs, or the Admins while the client has no CSM. */
export async function handlersOf(t: Pick<ClientTicket, "kind" | "client_id" | "csm_user_id" | "about_order_id">, db: Db = prisma): Promise<number[]> {
  if (t.kind === "COMPLAINT") return superAdminIds(db);
  const csms = ids(await csmsOf(t, db));
  return csms.length ? csms : adminIds(db);
}

export const ticketLink = (t: { id: number; kind: ClientTicketKind }) => `${t.kind === "COMPLAINT" ? "complaint" : "request"}/${t.id}`;

/** No active CSM on the client or on the request: it waits for the Admin to give it to one. */
export const NO_CSM: Prisma.ClientTicketWhereInput = {
  NOT: [{ client: { branchCsms: { some: { OR: [{ csmUser: { is_active: true } }, { backupCsm: { is_active: true } }] } } } }, { csm: { is_active: true } }],
};

/* ------------------------------------------------------------------ time limits */

export type TicketLimits = (typeof SETTINGS)["client_ticket_limits"]["default"];
export const limitHours = (kind: ClientTicketKind, l: TicketLimits) => (kind === "COMPLAINT" ? l.complaint_hours : l.request_hours);
export const isLate = (t: Pick<ClientTicket, "kind" | "status" | "waiting_since">, l: TicketLimits, now = new Date()) =>
  t.status === "OPEN" && +now - +t.waiting_since > limitHours(t.kind, l) * 3_600_000;
