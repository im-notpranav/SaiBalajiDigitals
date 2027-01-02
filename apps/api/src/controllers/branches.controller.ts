import { Request, Response } from "express";
import type { Prisma, Role } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { forgetBranchCount } from "../utils/branch-tags";
import { OPEN_STATUSES } from "../utils/order-status";
import { branchSchema } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";

/**
 * The company's branches (owner, 2026-12-29). Admins see them; the super admin corrects their
 * details, and opens or closes one. People can be put in an open branch only, so a branch is opened
 * first and then filled: the page lists what it still needs (docs/planning/BRANCHES_PLAN.md).
 */

const include = {
  _count: {
    select: {
      users: { where: { deleted_at: null, is_active: true } },
      machines: { where: { is_active: true } },
      vehicles: { where: { is_active: true } },
    },
  },
} satisfies Prisma.BranchInclude;
type Row = Prisma.BranchGetPayload<{ include: typeof include }>;

const out = (b: Row) => ({
  id: b.id,
  name: b.name,
  code: b.code,
  address: b.address,
  phone: b.phone,
  office_lat: b.office_lat,
  office_lng: b.office_lng,
  office_radius_m: b.office_radius_m,
  is_active: b.is_active,
  is_default: b.is_default,
  staff: b._count.users,
  machines: b._count.machines,
  vehicles: b._count.vehicles,
});

/** What an open branch still needs before it can take work, in the order to do it. */
async function needsOf(id: number): Promise<string[]> {
  const active = { is_active: true, deleted_at: null, branch_id: id } as const;
  const [roles, machines, defaults, areas, clients] = await Promise.all([
    prisma.user.findMany({ where: active, select: { role: true, extra_roles: true } }),
    prisma.machine.count({ where: { branch_id: id, is_active: true } }),
    prisma.mediaMachine.count({ where: { machine: { branch_id: id, is_active: true } } }),
    prisma.area.count({ where: { base_branch_id: id, is_active: true } }),
    prisma.clientBranchCsm.count({ where: { branch_id: id, csm_user_id: { not: null } } }),
  ]);
  const has = (role: Role) => roles.some((u) => u.role === role || u.extra_roles.includes(role));
  return [
    !has("BRANCH_MANAGER") && "Branch Manager",
    !has("OPERATION_MANAGER") && "Production Manager",
    !has("PRODUCTION_MANAGER") && "Production Executive",
    !has("CSM") && "CSM",
    !has("PRODUCTION") && "operator",
    !machines && "machines",
    !defaults && "a machine for each line item it makes",
    !areas && "Base City areas",
    !clients && "a CSM for its clients",
  ].filter((x): x is string => !!x);
}

/** GET /api/branches */
export const listBranches = async (_req: Request, res: Response) => {
  try {
    const branches = await prisma.branch.findMany({ include, orderBy: { id: "asc" } });
    // The default branch has been at work all along.
    const needs = await Promise.all(branches.map((b) => (b.is_active && !b.is_default ? needsOf(b.id) : [])));
    return res.json({ branches: branches.map((b, i) => ({ ...out(b), needs: needs[i] })) });
  } catch (err) {
    console.error("listBranches", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** PATCH /api/branches/:id {name?, address?, phone?} */
export const updateBranch = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id" });
  const parsed = branchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
  try {
    const branch = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      return tx.branch.update({ where: { id }, data: parsed.data, include });
    });
    return res.json({ branch: out(branch) });
  } catch (err: any) {
    if (err?.code === "P2002") return res.status(409).json({ message: "Another branch already has that name." });
    if (err?.code === "P2025") return res.status(404).json({ message: "Branch not found." });
    console.error("updateBranch", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/branches/:id/open and /close. From the first other branch opened, head office gets the
 * branch picker and tags. One is closed only when nobody works there and none of its orders are open.
 */
export const setBranchOpen = (is_active: boolean) => async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id" });
  try {
    const branch = await prisma.branch.findUnique({ where: { id }, include });
    if (!branch) return res.status(404).json({ message: "Branch not found." });
    if (!is_active) {
      if (branch.is_default) return res.status(400).json({ message: `${branch.name} is the main branch and stays open.` });
      const orders = await prisma.order.count({ where: { branch_id: id, status: { in: OPEN_STATUSES } } });
      const inUse = [branch._count.users && `${branch._count.users} staff`, orders && `${orders} open order${orders === 1 ? "" : "s"}`].filter(Boolean);
      if (inUse.length) return res.status(409).json({ message: `${branch.name} still has ${inUse.join(" and ")}. Move or finish them first.` });
    }
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      return tx.branch.update({ where: { id }, data: { is_active }, include });
    });
    forgetBranchCount();
    return res.json({ branch: { ...out(saved), needs: is_active && !saved.is_default ? await needsOf(id) : [] } });
  } catch (err) {
    console.error("setBranchOpen", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
