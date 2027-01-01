import type { Prisma } from "@prisma/client";
import { currentBranch } from "./branch-scope";
import { cityBranchCode, cityBranchId } from "./branch-city";
import { defaultBranchId } from "./branches";
import type { prisma } from "./prisma";

/**
 * Base City by branch (owner, 2026-12-29): a place is Base City for the one branch whose team reaches
 * it without travelling, and Out of Base City for the others. Pages and files still say LOCAL or
 * NON_LOCAL; this is where that is worked out.
 */
export type Locality = "LOCAL" | "NON_LOCAL";
type Based = { base_branch_id: number | null };
type Place = { name: string; district?: string | null };

/** For a branch; for none (head office looking at the list), whether it is any branch's Base City. */
export const localityOf = (a: Based, branch: number | null | undefined = currentBranch()): Locality =>
  a.base_branch_id !== null && (branch == null || a.base_branch_id === branch) ? "LOCAL" : "NON_LOCAL";

/** An area as pages read it. */
export const withLocality = <A extends Based>(a: A, branch?: number | null) => ({ ...a, locality: localityOf(a, branch) });

/**
 * The column to save for what was picked, or nothing when it stays as it is. `d` is the body, with
 * the place's name and district as they are saved; `current` is the place as it was.
 *
 * A branch picked by hand wins. Else a place in a branch's own city is that branch's Base City, also
 * when Out of Base City was sent (owner, 2027-01-01): when it is new, when its name or district moves
 * it into the city, and when it had no branch. A place the Admin gave to another branch stays there
 * through its other edits. Otherwise Base City with no branch named keeps the branch it has, else is
 * the reader's, else the default one.
 */
export async function baseColumn(
  db: Prisma.TransactionClient | typeof prisma,
  d: Partial<Place> & { locality?: Locality; base_branch_id?: number | null },
  current?: (Based & Place) | null,
): Promise<{ base_branch_id?: number | null }> {
  // The edit form sends the branch it opened with, so only another one is a choice.
  if (d.locality === "LOCAL" && d.base_branch_id != null && d.base_branch_id !== current?.base_branch_id) return { base_branch_id: d.base_branch_id };
  const place = { name: d.name ?? current?.name ?? "", district: d.district === undefined ? current?.district : d.district };
  const moved = !current || current.base_branch_id === null || cityBranchCode(place) !== cityBranchCode(current);
  const city = moved || d.locality === "NON_LOCAL" ? await cityBranchId(db, place) : null;
  if (city !== null) return { base_branch_id: city };
  if (d.locality === undefined) return {};
  if (d.locality === "NON_LOCAL") return { base_branch_id: null };
  return { base_branch_id: d.base_branch_id ?? current?.base_branch_id ?? currentBranch() ?? (await defaultBranchId(db)) };
}
