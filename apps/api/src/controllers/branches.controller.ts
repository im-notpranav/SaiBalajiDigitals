import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { branchSchema } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";

/**
 * The company's branches (owner, 2026-12-29). Admins see them; the super admin corrects their
 * details. Opening one is not offered yet: until each branch sees only its own work (phase 5 of
 * docs/planning/BRANCHES_PLAN.md), a second branch's work would mix with Hyderabad's.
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
  is_active: b.is_active,
  is_default: b.is_default,
  staff: b._count.users,
  machines: b._count.machines,
  vehicles: b._count.vehicles,
});

/** GET /api/branches */
export const listBranches = async (_req: Request, res: Response) => {
  try {
    const branches = await prisma.branch.findMany({ include, orderBy: { id: "asc" } });
    return res.json({ branches: branches.map(out) });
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
