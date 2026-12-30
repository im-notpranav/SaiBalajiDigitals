import { todayIst } from "./report-range";
import { AsyncLocalStorage } from "node:async_hooks";
import { prisma } from "./prisma";

/**
 * Work of a CSM on leave (owner, 2026-12-30). On the days of an approved leave, and on no other,
 * the CSM who covers it works on that person's clients and orders as on their own. `authenticate`
 * reads whom the signed-in CSM covers today, so it starts and ends by itself.
 *
 * Every rule that asks "is this the CSM's own?" goes through `csmIds` or `isTheirs`. Targets,
 * incentives and sales figures do not: an order stays with the CSM on leave.
 */
export interface Covered {
  id: number;
  name: string;
  /** The last day, YYYY-MM-DD. */
  until: string;
}
const store = new AsyncLocalStorage<{ userId: number; covered: Covered[] }>();

/** Whom this CSM covers on a day. */
export async function coveredBy(userId: number, day = todayIst()): Promise<Covered[]> {
  const date = new Date(`${day}T00:00:00Z`);
  const rows = await prisma.csmLeave.findMany({
    where: { cover_id: userId, status: "APPROVED", from_date: { lte: date }, to_date: { gte: date } },
    select: { to_date: true, user: { select: { id: true, name: true } } },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => ({ ...r.user, until: r.to_date.toISOString().slice(0, 10) }));
}

export const withCover = <T>(userId: number, covered: Covered[], run: () => T): T => (covered.length ? store.run({ userId, covered }, run) : run());

/** Whom this person covers in this request: nobody when the request is someone else's. */
export const coveredNow = (userId: number): Covered[] => {
  const s = store.getStore();
  return s?.userId === userId ? s.covered : [];
};

/** The CSM and those they cover today. */
export const csmIds = (userId: number): number[] => [userId, ...coveredNow(userId).map((c) => c.id)];

/** The same as a database filter; one plain id for everyone who covers nobody. */
export const csmFilter = (userId: number): number | { in: number[] } => {
  const ids = csmIds(userId);
  return ids.length === 1 ? userId : { in: ids };
};

/** True for the CSM's own record, or one of a CSM they cover today. */
export const isTheirs = (ownerId: number | null | undefined, userId: number) => ownerId != null && csmIds(userId).includes(ownerId);
