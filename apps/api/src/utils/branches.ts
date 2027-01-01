import { ROLE_LABEL } from "./roles";
import { BRANCH_ROLES, setHomeBranch } from "./branch-scope";
import { manyBranches } from "./branch-tags";
import { prisma } from "./prisma";

export { BRANCH_ROLES };

/**
 * Branches (owner, 2026-12-29; docs/planning/BRANCHES_PLAN.md).
 *
 * People in these roles work in a branch. Everyone else is head office and has none. The database
 * holds to the same list (trigger user_branch), and the web's copy is in api/branches.ts: change
 * all three together.
 */
export const worksInBranch = (role: string) => (BRANCH_ROLES as readonly string[]).includes(role);

/**
 * The branch a person is held to while acting in a role, or null for all of them. Someone who
 * switches to a head office role they also hold sees every branch while in it. An Operations Head
 * with a branch is a Branch Head.
 */
export const branchScopeOf = (role: string, branchId: number | null) => (worksInBranch(role) || role === "OPERATIONS_HEAD" ? branchId : null);

let standard: number | undefined;
/** The default branch's id: Hyderabad. It never changes, so it is read once. */
export const defaultBranchId = async (db: Pick<typeof prisma, "branch"> = prisma) =>
  (standard ??= setHomeBranch((await db.branch.findFirstOrThrow({ where: { is_default: true }, select: { id: true } })).id));

/** The branch a request in this role is held to, or null for all of them. */
export const scopeFor = async (role: string, branchId: number | null): Promise<number | null> => {
  const standing = await defaultBranchId();
  return branchScopeOf(role, branchId) ?? (worksInBranch(role) ? standing : null);
};

/**
 * What the app shows of branches at the top: branch staff their own, and head office the ones it
 * may look at one by one. Nothing while only one branch is open.
 */
export async function branchView(role: string, branchId: number | null) {
  if (role === "CLIENT") return {};
  const select = { id: true, name: true, code: true } as const;
  const scope = await scopeFor(role, branchId);
  const open = await prisma.branch.findMany({ where: { is_active: true }, select, orderBy: { id: "asc" } });
  if (scope === null) return open.length > 1 ? { branches: open } : {};
  const mine = open.find((b) => b.id === scope) ?? (await prisma.branch.findUnique({ where: { id: scope }, select }));
  return mine && (open.length > 1 || open[0]?.id !== scope) ? { branch: mine } : {};
}

/**
 * The branch a CSM works in. A head office person who is also a CSM has none of their own, and acts
 * as one in the default branch.
 */
export const csmBranch = async (db: Pick<typeof prisma, "branch" | "user">, userId: number) =>
  (await db.user.findUnique({ where: { id: userId }, select: { branch_id: true } }))?.branch_id ?? (await defaultBranchId(db));

/**
 * Why a person in this role may not be given this branch, or null when they may. `current` is the
 * branch they are in now, which they may keep even when it is not open.
 */
export function branchProblemOf(role: string, branch: { id: number; name: string; is_active: boolean } | null, current?: number | null): string | null {
  // An Operations Head with a branch is its Branch Head.
  if (role === "OPERATIONS_HEAD" && !branch) return null;
  if (!worksInBranch(role) && role !== "OPERATIONS_HEAD") return branch ? `${ROLE_LABEL[role] ?? role} is a head office role and has no branch.` : null;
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

/** Whether this reader's orders say which branch they are of: head office's do, once a second branch is open. */
export const tagsBranch = async (user: { branch_id: number | null; role: string }) =>
  user.branch_id === null && user.role !== "CLIENT" && (await manyBranches());
