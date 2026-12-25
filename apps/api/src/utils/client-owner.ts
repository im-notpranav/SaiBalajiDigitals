import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * Who may open orders for a client (2026-12-11, D7/D8): the client's CSM, its backup CSM, and
 * admins. A client with no CSM set (house clients such as "Sai Balaji Digitals", or a blank
 * CSM in the client sheet) is open to every CSM.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export async function uniqueClientId(db: Db, name: string): Promise<number | null> {
  if (!name.trim()) return null;
  const rows = await db.$queryRaw<{id:number}[]>`SELECT id FROM "Client" WHERE lower(btrim(name)) = lower(btrim(${name}::text)) LIMIT 2`;
  return rows.length === 1 ? rows[0]!.id : null;
}

/**
 * Whether this CSM looks after the client for this kind of work: its own CSM always (2026-12-11),
 * even once the client is archived, and its backup only when the admin has ticked it for them.
 */
export async function delegated(db: Db, clientId: number | null, userId: number, action: "backup_finance" | "backup_conversion") {
  return !!clientId && !!await db.client.findFirst({
    where: {
      id: clientId,
      OR: [{ csm_user_id: userId }, { is_active: true, backup_csm_user_id: userId, [action]: true }],
    },
    select: { id: true },
  });
}

/** False for a backup CSM the admin has not ticked for conversion, even on an order they raised. */
export const mayConvertFor = (
  client: { csm_user_id: number | null; backup_csm_user_id: number | null; backup_conversion: boolean },
  userId: number,
) => client.csm_user_id === userId || client.backup_csm_user_id !== userId || client.backup_conversion;

export interface ClientOwners {
  name: string;
  csm: { id: number; name: string } | null;
  backup: { id: number; name: string } | null;
}

export async function ownersOf(db: Db, clientName: string): Promise<ClientOwners | null> {
  const c = await db.client.findFirst({
    where: { name: { equals: clientName, mode: "insensitive" } },
    select: {
      name: true,
      csmUser: { select: { id: true, name: true } },
      backupCsm: { select: { id: true, name: true } },
    },
  });
  return c ? { name: c.name, csm: c.csmUser, backup: c.backupCsm } : null;
}

/** Null when this CSM may open orders for the client, else the reason, in words. */
export function ownerProblem(owners: ClientOwners | null, csmUserId: number, who: "you" | string = "you"): string | null {
  if (!owners || !owners.csm) return null;
  if (owners.csm.id === csmUserId || owners.backup?.id === csmUserId) return null;
  const allowed = owners.backup ? `${owners.csm.name} (backup ${owners.backup.name})` : owners.csm.name;
  return who === "you"
    ? `${owners.name} is ${allowed}'s client. Only they or an admin can open its orders.`
    : `${owners.name} is ${allowed}'s client, not ${who}'s. Pick that CSM, or change the client's CSM in Master Library.`;
}

/** Null when this CSM may open orders for the client, else the reason. */
export async function csmMayOpen(db: Db, clientName: string, csmUserId: number, who: "you" | string = "you") {
  return ownerProblem(await ownersOf(db, clientName), csmUserId, who);
}

/**
 * An approved ask to borrow the client for one order (owner, 2026-12-20), not yet used. The
 * oldest first, so one order uses up one approval.
 */
export function borrowedAccess(db: Db, clientName: string, csmUserId: number) {
  return db.clientAccessRequest.findFirst({
    where: { requester_id: csmUserId, status: "APPROVED", client: { name: { equals: clientName, mode: "insensitive" } } },
    orderBy: { id: "asc" },
    select: { id: true, owner_id: true },
  });
}

/**
 * The owner check for opening a new order, with borrowing: null when the CSM may open it
 * (their client, or an approval to borrow it), else the reason. `borrowing` is the approval the
 * order must use up, inside its transaction, with useBorrowedAccess.
 */
export async function csmMayOpenNew(db: Db, clientName: string, csmUserId: number, who: "you" | string = "you") {
  const problem = await csmMayOpen(db, clientName, csmUserId, who);
  if (!problem) return { problem: null, borrowing: null };
  const borrowing = await borrowedAccess(db, clientName, csmUserId);
  if (borrowing) return { problem: null, borrowing };
  return { problem: who === "you" ? `${problem} You can ask them for one order in Client Access.` : problem, borrowing: null };
}

/** An approval was used by two orders at once. */
export class BorrowConflict extends Error {}

/** Use up the approval for the order just opened. Call inside the order's transaction. */
export async function useBorrowedAccess(tx: Prisma.TransactionClient, accessId: number, orderId: number) {
  const { count } = await tx.clientAccessRequest.updateMany({
    where: { id: accessId, status: "APPROVED" },
    data: { status: "USED", used_order_id: orderId, used_at: new Date() },
  });
  if (count !== 1) throw new BorrowConflict("This client's one-order access was just used. Ask its CSM again.");
}

/** The where-clause for clients a CSM may open orders for, borrowed ones included. */
export const clientsOpenTo = (csmUserId: number, borrowed = false): Prisma.ClientWhereInput => ({
  OR: [
    { csm_user_id: null },
    { csm_user_id: csmUserId },
    { backup_csm_user_id: csmUserId },
    ...(borrowed ? [{ accessRequests: { some: { requester_id: csmUserId, status: "APPROVED" as const } } }] : []),
  ],
});

/**
 * The clients a CSM's pick-lists show: the active ones open to them, and the archived ones they
 * own or back up, which a new order makes active again (owner, 2026-12-25).
 */
export const clientsShownTo = (csmUserId: number, borrowed = false): Prisma.ClientWhereInput => ({
  OR: [
    { is_active: true, ...clientsOpenTo(csmUserId, borrowed) },
    { is_active: false, OR: [{ csm_user_id: csmUserId }, { backup_csm_user_id: csmUserId }] },
  ],
});

/** "Sai Balaji Digitals", "Others" and blanks in the client sheet mean no single CSM owns it. */
export const OPEN_CSM_WORDS = new Set(["", "sai balaji digitals", "sbd", "others", "other", "all", "any", "na", "n/a", "-"]);

/**
 * Match a CSM name from the client sheet to an active CSM user. Exact (case and spaces ignored)
 * on name or username first, else the only CSM whose name starts with it ("Shiva" for "Shiva M").
 * Returns null for an open word, undefined when nobody (or more than one) matches.
 */
export function matchCsm(raw: string | null | undefined, csms: { id: number; name: string; username: string }[]): number | null | undefined {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "");
  const t = norm(raw ?? "");
  if (OPEN_CSM_WORDS.has(t)) return null;
  const exact = csms.filter((c) => norm(c.name) === t || norm(c.username) === t);
  if (exact.length === 1) return exact[0]!.id;
  if (exact.length > 1) return undefined;
  const starts = csms.filter((c) => norm(c.name).startsWith(t + " ") || t.startsWith(norm(c.name) + " "));
  return starts.length === 1 ? starts[0]!.id : undefined;
}
