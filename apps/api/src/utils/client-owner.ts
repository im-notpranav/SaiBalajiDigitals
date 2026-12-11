import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * Who may open orders for a client (2026-12-11, D7/D8): the client's CSM, its backup CSM, and
 * admins. A client with no CSM set (house clients such as "Sai Balaji Digitals", or a blank
 * CSM in the client sheet) is open to every CSM.
 */

type Db = Prisma.TransactionClient | typeof prisma;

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

/** The where-clause for clients a CSM may open orders for. */
export const clientsOpenTo = (csmUserId: number): Prisma.ClientWhereInput => ({
  OR: [{ csm_user_id: null }, { csm_user_id: csmUserId }, { backup_csm_user_id: csmUserId }],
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
