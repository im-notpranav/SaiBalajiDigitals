import type { Prisma } from "@prisma/client";
import { currentBranch } from "./branch-scope";
import { defaultBranchId } from "./branches";
import type { prisma } from "./prisma";

/**
 * Base City by branch (owner, 2026-12-29): a place is Base City for the one branch whose team reaches
 * it without travelling, and Out of Base City for the others. Pages and files still say LOCAL or
 * NON_LOCAL; this is where that is worked out.
 */
export type Locality = "LOCAL" | "NON_LOCAL";
type Based = { base_branch_id: number | null };

/** For a branch; for none (head office looking at the list), whether it is any branch's Base City. */
export const localityOf = (a: Based, branch: number | null | undefined = currentBranch()): Locality =>
  a.base_branch_id !== null && (branch == null || a.base_branch_id === branch) ? "LOCAL" : "NON_LOCAL";

/** An area as pages read it. */
export const withLocality = <A extends Based>(a: A, branch?: number | null) => ({ ...a, locality: localityOf(a, branch) });

/**
 * The column to save for what was picked, or nothing when it was not asked. Base City with no branch
 * named keeps the branch it has, else is the reader's, else the default one.
 */
export async function baseColumn(
  db: Prisma.TransactionClient | typeof prisma,
  d: { locality?: Locality; base_branch_id?: number | null },
  current?: Based | null,
): Promise<{ base_branch_id?: number | null }> {
  if (d.locality === undefined) return {};
  if (d.locality === "NON_LOCAL") return { base_branch_id: null };
  return { base_branch_id: d.base_branch_id ?? current?.base_branch_id ?? currentBranch() ?? (await defaultBranchId(db)) };
}
