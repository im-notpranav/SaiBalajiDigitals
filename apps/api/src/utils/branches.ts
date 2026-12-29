import { ROLE_LABEL } from "./roles";
import { prisma } from "./prisma";

/**
 * Branches (owner, 2026-12-29; docs/planning/BRANCHES_PLAN.md). Phase 1: people and records carry
 * their branch, and nothing is kept apart by it yet.
 *
 * People in these roles work in a branch. Everyone else is head office and has none. The database
 * holds to the same list (trigger user_branch), and the web's copy is in api/branches.ts: change
 * all three together.
 */
export const BRANCH_ROLES = ["CSM", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "PRODUCTION", "DESIGNER", "PASTER", "HELPER", "DRIVER"] as const;

export const worksInBranch = (role: string) => (BRANCH_ROLES as readonly string[]).includes(role);

/**
 * Why a person in this role may not be given this branch, or null when they may. `current` is the
 * branch they are in now, which they may keep even when it is not open.
 */
export function branchProblemOf(role: string, branch: { id: number; name: string; is_active: boolean } | null, current?: number | null): string | null {
  if (!worksInBranch(role)) return branch ? `${ROLE_LABEL[role] ?? role} is a head office role and has no branch.` : null;
  if (!branch) return "Pick the branch they work in.";
  return branch.is_active || branch.id === current ? null : `${branch.name} is not open yet.`;
}

/**
 * The same, from a branch's id. Left out (undefined) is always fine: the database keeps the branch
 * they have, or gives the default one.
 */
export async function branchProblem(role: string, branchId: number | null | undefined, current?: number | null): Promise<string | null> {
  if (branchId === undefined) return null;
  const branch = branchId === null ? null : await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, name: true, is_active: true } });
  if (branchId !== null && !branch) return "That branch is not in the list. Reload and try again.";
  return branchProblemOf(role, branch, current);
}
