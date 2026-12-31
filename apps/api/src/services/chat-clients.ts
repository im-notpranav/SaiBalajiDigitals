import type { Prisma } from "@prisma/client";
import { acrossBranches } from "../utils/branch-scope";
import { coveredBy } from "../utils/csm-cover";
import { prisma } from "../utils/prisma";
import { todayIst } from "../utils/report-range";
import { withRole } from "../utils/roles";

/**
 * Clients in the staff chat (owner, 2026-12-31). The rules kept here:
 * - a client's login writes in private only to the client's CSM and backup CSM (of any branch),
 *   whoever covers one of them on leave today, and the Admins; those same people write to it;
 * - nobody else on the staff, and no other client, has a private chat with it;
 * - in a group a client was added to, everyone reads and writes as usual. Those same people may
 *   add the client there, and take it out again.
 * It is worked out on each call, so a new CSM or the end of a leave counts at once.
 */
type Party = { id: number; role: string; client_id: number | null };

const party = { id: true, role: true, client_id: true } as const;

/** The staff a client's login may write to. */
export async function contactsOf(clientId: number | null): Promise<Prisma.UserWhereInput> {
  const looking = await acrossBranches(async () => {
    const rows = clientId ? await prisma.clientBranchCsm.findMany({ where: { client_id: clientId }, select: { csm_user_id: true, backup_csm_user_id: true } }) : [];
    const csms = rows.flatMap((r) => [r.csm_user_id, r.backup_csm_user_id]).filter((id): id is number => id !== null);
    if (!csms.length) return [];
    const today = new Date(`${todayIst()}T00:00:00Z`);
    const covers = await prisma.csmLeave.findMany({
      where: { user_id: { in: csms }, cover_id: { not: null }, status: "APPROVED", from_date: { lte: today }, to_date: { gte: today } },
      select: { cover_id: true },
    });
    return [...csms, ...covers.map((c) => c.cover_id!)];
  });
  return { is_active: true, deleted_at: null, role: { not: "CLIENT" }, AND: [{ OR: [{ id: { in: looking } }, withRole("ADMIN")] }] };
}

/** The client logins this person on the staff may write to, and add to a group: contactsOf from the other side. */
export async function clientsOf(user: { id: number; roles: string[] }): Promise<Prisma.UserWhereInput> {
  const login: Prisma.UserWhereInput = { is_active: true, deleted_at: null, role: "CLIENT" };
  if (user.roles.includes("ADMIN")) return login;
  if (user.roles.includes("CLIENT")) return { id: -1 };
  const csms = [user.id, ...(await acrossBranches(() => coveredBy(user.id))).map((c) => c.id)];
  return { ...login, client: { branchCsms: { some: { OR: [{ csm_user_id: { in: csms } }, { backup_csm_user_id: { in: csms } }] } } } };
}

/** May these two write to each other in private? Staff always may; a client only with its contacts. */
export async function mayWrite(a: Party, b: Party): Promise<boolean> {
  if (a.role !== "CLIENT" && b.role !== "CLIENT") return true;
  if (a.role === "CLIENT" && b.role === "CLIENT") return false;
  const [client, staff] = a.role === "CLIENT" ? [a, b] : [b, a];
  const where = await contactsOf(client.client_id);
  return acrossBranches(async () => (await prisma.user.count({ where: { AND: [{ id: staff.id }, where] } })) > 0);
}

/** The same by id, for two people whose details are not at hand. */
export async function mayWriteIds(a: number, b: number): Promise<boolean> {
  const people = await acrossBranches(() => prisma.user.findMany({ where: { id: { in: [a, b] } }, select: party }));
  return people.length === 2 && mayWrite(people[0]!, people[1]!);
}

/** A client sees the picture of its contacts and of the people in its chats, and of nobody else. */
export async function clientMaySeePhoto(clientLogin: number, personId: number): Promise<boolean> {
  if (clientLogin === personId || (await mayWriteIds(clientLogin, personId))) return true;
  const here = (user_id: number) => ({ members: { some: { user_id, left_at: null } } });
  return (await prisma.chatRoom.count({ where: { status: "ACTIVE", AND: [here(clientLogin), here(personId)] } })) > 0;
}
