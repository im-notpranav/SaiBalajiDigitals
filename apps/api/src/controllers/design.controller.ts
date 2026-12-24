import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { withFy } from "../utils/fy";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { designPathSchema } from "../utils/validators";

/**
 * The Designer (owner, 2026-12-22): puts one location on an order, the folder on the office
 * network that holds its design files. The operator copies it and opens it in File Explorer.
 * Optional for now: nothing in an order's progress waits for it.
 */

/** PUT /api/orders/:id/design — set, change or clear the order's design location. */
export const setDesignPath = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = designPathSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { path } = parsed.data;
    const order = await prisma.order.findUnique({ where: { id }, select: { id: true, status: true, merged_into_id: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (order.merged_into_id) return res.status(400).json({ message: "This order was combined into another. Set the location there." });
    if (order.status === "Completed" || order.status === "PaymentReceived") {
      return res.status(400).json({ message: "This order is closed." });
    }
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      return tx.order.update({
        where: { id },
        data: { design_path: path, design_set_at: path ? new Date() : null, design_set_by: path ? req.user!.id : null },
        select: { id: true, design_path: true, design_set_at: true, designSetter: { select: { id: true, name: true } } },
      });
    });
    return res.json({ order: saved });
  } catch (err) {
    console.error("setDesignPath", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/dashboard/designer — orders in production with and without a design location. */
export const getDesignerDashboard = async (req: Request, res: Response) => {
  try {
    // Active is the stage before installation: the files are still needed on the machines.
    const active = withFy({ status: "Active", merged_into_id: null, items: { some: {} } }, req.fy);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const month = new Date(today.getFullYear(), today.getMonth(), 1);
    const pick = {
      id: true,
      order_no: true,
      client_name: true,
      creator_name: true,
      created_by: true,
      date: true,
      created_at: true,
      design_path: true,
      design_set_at: true,
      designSetter: { select: { id: true, name: true } },
      _count: { select: { stores: true, items: true } },
    } as const;
    const [missing, ready, setToday, setThisMonth, waiting, recent] = await Promise.all([
      prisma.order.count({ where: { AND: [active, { design_path: null }] } }),
      prisma.order.count({ where: { AND: [active, { design_path: { not: null } }] } }),
      prisma.order.count({ where: { design_set_at: { gte: today }, design_path: { not: null } } }),
      prisma.order.count({ where: { design_set_at: { gte: month }, design_path: { not: null } } }),
      prisma.order.findMany({ where: { AND: [active, { design_path: null }] }, select: pick, orderBy: [{ created_at: "desc" }], take: 300 }),
      prisma.order.findMany({ where: { design_path: { not: null } }, select: pick, orderBy: [{ design_set_at: "desc" }], take: 10 }),
    ]);
    const flat = ({ _count, ...o }: (typeof waiting)[number]) => ({ ...o, store_count: _count.stores, item_count: _count.items });
    return res.json({ summary: { missing, ready, set_today: setToday, set_this_month: setThisMonth }, waiting: waiting.map(flat), recent: recent.map(flat) });
  } catch (err) {
    console.error("getDesignerDashboard", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
