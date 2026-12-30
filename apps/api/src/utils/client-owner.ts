import { coveredNow, csmFilter, isTheirs } from "./csm-cover";
import type { Prisma } from "@prisma/client";
import { currentBranch } from "./branch-scope";
import { csmBranch } from "./branches";
import { prisma } from "./prisma";

/**
 * Who may open orders for a client (2026-12-11, D7/D8): the client's CSM, its backup CSM, and
 * admins. Each branch has its own CSM for a client (owner, 2026-12-29). A client with no CSM in a
 * branch (house clients such as "Sai Balaji Digitals", or a blank CSM in the client sheet) is open
 * to every CSM of that branch.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export async function uniqueClientId(db: Db, name: string): Promise<number | null> {
  if (!name.trim()) return null;
  const rows = await db.$queryRaw<{id:number}[]>`SELECT id FROM "Client" WHERE lower(btrim(name)) = lower(btrim(${name}::text)) LIMIT 2`;
  return rows.length === 1 ? rows[0]!.id : null;
}

/** The clients this person is the CSM of, with those of a CSM they cover today. A CSM works in one branch, so it is always that branch's. */
export const ownedBy = (userId: number): Prisma.ClientWhereInput => ({ branchCsms: { some: { csm_user_id: csmFilter(userId) } } });
export const backedBy = (userId: number): Prisma.ClientWhereInput => ({ branchCsms: { some: { backup_csm_user_id: csmFilter(userId) } } });
/** The clients with no CSM in a branch; none given means the default branch. */
export const openIn = (branch: number | null = currentBranch()): Prisma.ClientWhereInput => ({
  branchCsms: { none: { csm_user_id: { not: null }, ...(branch === null ? { branch: { is_default: true } } : { branch_id: branch }) } },
});

const person = { select: { id: true, name: true, phone: true, is_active: true } } as const;
/** To select on a client whose CSMs are read with csmIn, csmShown or withCsms. */
export const clientCsms = {
  branchCsms: {
    select: {
      branch_id: true, csm_user_id: true, backup_csm_user_id: true, backup_finance: true, backup_conversion: true,
      csmUser: person, backupCsm: person, branch: { select: { name: true, code: true, is_default: true } },
    },
    orderBy: { branch_id: "asc" },
  },
} satisfies Prisma.ClientSelect;
type CsmRow = Prisma.ClientGetPayload<{ select: typeof clientCsms }>["branchCsms"][number];
type WithCsms = { branchCsms: CsmRow[] };

/** Who looks after the client in a branch: the reader's when none is given, for head office the default one. */
export const csmIn = (c: WithCsms | null | undefined, branch: number | null = currentBranch()): CsmRow | undefined =>
  c?.branchCsms.find((r) => (branch === null ? r.branch.is_default : r.branch_id === branch));

const idName = (u: { id: number; name: string } | null | undefined) => (u ? { id: u.id, name: u.name } : null);

/**
 * The client's CSM as a list shows it. Head office reads every branch's, those of another than the
 * default with its code: "Ravi, Sita (VJA)".
 */
export function csmShown(c: WithCsms): { id: number; name: string } | null {
  const rows = c.branchCsms.filter((r) => r.csmUser).sort((a, b) => Number(b.branch.is_default) - Number(a.branch.is_default));
  if (!rows.length) return null;
  const tag = currentBranch() === null;
  return { id: rows[0]!.csmUser!.id, name: rows.map((r) => (tag && !r.branch.is_default ? `${r.csmUser!.name} (${r.branch.code})` : r.csmUser!.name)).join(", ") };
}

/**
 * A client for the Master Library: the plain CSM fields are the reader's branch (the default one for
 * head office), and branch_csms holds every branch's.
 */
export function withCsms<C extends WithCsms>({ branchCsms, ...c }: C) {
  const main = csmIn({ branchCsms });
  return {
    ...c,
    csm_user_id: main?.csm_user_id ?? null,
    backup_csm_user_id: main?.backup_csm_user_id ?? null,
    backup_finance: main?.backup_finance ?? false,
    backup_conversion: main?.backup_conversion ?? false,
    csmUser: idName(main?.csmUser),
    backupCsm: idName(main?.backupCsm),
    csm_shown: csmShown({ branchCsms })?.name ?? null,
    branch_csms: branchCsms.map((r) => ({
      branch_id: r.branch_id, branch_name: r.branch.name,
      csm_user_id: r.csm_user_id, backup_csm_user_id: r.backup_csm_user_id, backup_finance: r.backup_finance, backup_conversion: r.backup_conversion,
      csm: idName(r.csmUser), backup: idName(r.backupCsm),
    })),
  };
}

/**
 * Whether this CSM looks after the client for this kind of work: its own CSM always (2026-12-11),
 * even once the client is archived, and its backup only when the admin has ticked it for them.
 */
export async function delegated(db: Db, clientId: number | null, userId: number, action: "backup_finance" | "backup_conversion") {
  return !!clientId && !!await db.client.findFirst({
    where: {
      id: clientId,
      OR: [ownedBy(userId), { is_active: true, branchCsms: { some: { backup_csm_user_id: csmFilter(userId), [action]: true } } }],
    },
    select: { id: true },
  });
}

/** False for a backup CSM the admin has not ticked for conversion, even on an order they raised. */
export const mayConvertFor = (client: WithCsms, userId: number) => {
  const r = csmIn(client);
  return !r || isTheirs(r.csm_user_id, userId) || !isTheirs(r.backup_csm_user_id, userId) || r.backup_conversion;
};

export interface ClientOwners {
  name: string;
  csm: { id: number; name: string } | null;
  backup: { id: number; name: string } | null;
  /** The same for each branch the reader sees, for head office to pick a CSM of any of them. */
  branches?: { branch_id: number; csm: { id: number; name: string } | null; backup: { id: number; name: string } | null }[];
}

/** Who owns the client in a branch: the reader's when none is given. */
export async function ownersOf(db: Db, clientName: string, branch: number | null = currentBranch()): Promise<ClientOwners | null> {
  const c = await db.client.findFirst({
    where: { name: { equals: clientName, mode: "insensitive" } },
    select: { name: true, ...clientCsms },
  });
  if (!c) return null;
  const r = csmIn(c, branch);
  return {
    name: c.name, csm: idName(r?.csmUser), backup: idName(r?.backupCsm),
    branches: c.branchCsms.map((b) => ({ branch_id: b.branch_id, csm: idName(b.csmUser), backup: idName(b.backupCsm) })),
  };
}

/** Null when this CSM may open orders for the client, else the reason, in words. */
export function ownerProblem(owners: ClientOwners | null, csmUserId: number, who: "you" | string = "you"): string | null {
  if (!owners || !owners.csm) return null;
  if (isTheirs(owners.csm.id, csmUserId) || isTheirs(owners.backup?.id, csmUserId)) return null;
  const allowed = owners.backup ? `${owners.csm.name} (backup ${owners.backup.name})` : owners.csm.name;
  return who === "you"
    ? `${owners.name} is ${allowed}'s client. Only they or an admin can open its orders.`
    : `${owners.name} is ${allowed}'s client, not ${who}'s. Pick that CSM, or change the client's CSM in Master Library.`;
}

/** Null when this CSM may open orders for the client, else the reason. */
export async function csmMayOpen(db: Db, clientName: string, csmUserId: number, who: "you" | string = "you") {
  return ownerProblem(await ownersOf(db, clientName, await csmBranch(db, csmUserId)), csmUserId, who);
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

/**
 * Whose order a new one by this CSM is: the CSM on leave's when it is for a client of theirs that
 * this CSM covers today (owner, 2026-12-30), else their own.
 */
export async function orderCsm(db: Db, clientName: string, user: { id: number; name: string }): Promise<{ id: number; name: string }> {
  const covered = coveredNow(user.id);
  if (!covered.length) return { id: user.id, name: user.name };
  const owners = await ownersOf(db, clientName, await csmBranch(db, user.id));
  const away = (id?: number) => covered.find((c) => c.id === id);
  const forThem = away(owners?.csm?.id) ?? (owners?.csm && ![owners.csm.id, owners.backup?.id].includes(user.id) ? away(owners.backup?.id) : undefined);
  return forThem ? { id: forThem.id, name: forThem.name } : { id: user.id, name: user.name };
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

/** The where-clause for clients the CSM asking may open orders for, borrowed ones included. */
export const clientsOpenTo = (csmUserId: number, borrowed = false): Prisma.ClientWhereInput => ({
  OR: [
    openIn(),
    ownedBy(csmUserId),
    backedBy(csmUserId),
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
    { is_active: false, OR: [ownedBy(csmUserId), backedBy(csmUserId)] },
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
