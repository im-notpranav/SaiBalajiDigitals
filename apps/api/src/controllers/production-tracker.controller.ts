import { redoSelect } from "../utils/redo";
import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { withFy } from "../utils/fy";
import { STAGE_LABELS, TRACKER_STAGES, orderStage, storeStage, type TrackerStage } from "../utils/tracker-stage";

const DAY_MS = 86_400_000;
const OPEN_JOB_STATUSES: string[] = ["ASSIGNED", "STARTED", "HOLD"];

/**
 * GET /api/production-tracker — every active order between production start and installation,
 * at its least advanced store, with how long it has been there and who holds it (role review
 * D2, 2026-12-11). No money figures: the Production Manager oversees work, not billing.
 */
export const productionTracker = async (req: Request, res: Response) => {
  try {
    const orders = await prisma.order.findMany({
      // The financial year picked in the top bar (change list 2026-12-12 B).
      where: withFy({ status: "Active", is_lump_sum: false }, req.fy),
      select: {
        id: true,
        order_no: true,
        client_name: true,
        date: true,
        created_by: true,
        creator_name: true,
        stores: { select: { id: true, store_name: true, location: true, installed_at: true, no_printing: true }, orderBy: { s_no: "asc" } },
        items: {
          select: {
            ...redoSelect,
            order_store_id: true,
            production_completed: true,
            production_completed_at: true,
            machine_id: true,
            returned_at: true,
            installed_at: true,
            assignments: { select: { assigned_at: true, completed: true, user: { select: { name: true } } } },
          },
        },
        workJobs: {
          select: {
            status: true,
            start_date: true,
            started_at: true,
            completed_at: true,
            members: { select: { user: { select: { name: true } } } },
            stores: { select: { order_store_id: true } },
          },
        },
      },
      orderBy: { date: "asc" },
    });

    const now = Date.now();
    const rows = orders.flatMap((o) => {
      const open = o.stores.filter((s) => !s.installed_at);
      if (open.length === 0) return [];
      const stages = open.map((s) =>
        storeStage(
          o.items.filter((i) => i.order_store_id === s.id),
          // A job with no stores linked covers the whole order.
          o.workJobs.filter((j) => j.stores.length === 0 || j.stores.some((js) => js.order_store_id === s.id)),
          o.creator_name,
          o.date,
          s.no_printing,
        ),
      );
      const at = orderStage(stages)!;
      return [
        {
          id: o.id,
          order_no: o.order_no,
          client_name: o.client_name,
          csm: { id: o.created_by, name: o.creator_name },
          date: o.date,
          stage: at.stage,
          stage_label: STAGE_LABELS[at.stage],
          since: at.since,
          days: at.since ? Math.max(0, Math.floor((now - at.since.getTime()) / DAY_MS)) : null,
          holder: at.holder,
          on_hold: at.on_hold,
          stores_total: o.stores.length,
          stores_installed: o.stores.length - open.length,
          locations: [...new Set(open.map((s) => s.location))].join(", "),
          /** Field jobs still to run (assigned, started or on hold), so the page knows who has a team. */
          open_jobs: o.workJobs.filter((j) => OPEN_JOB_STATUSES.includes(j.status)).length,
        },
      ];
    });

    const counts = Object.fromEntries(TRACKER_STAGES.map((s) => [s, rows.filter((r) => r.stage === s).length])) as Record<TrackerStage, number>;
    // The newest order on top (owner, 2026-12-24).
    rows.sort((a, b) => b.date.getTime() - a.date.getTime() || b.id - a.id);
    return res.json({ orders: rows, counts, stages: TRACKER_STAGES.map((s) => ({ key: s, label: STAGE_LABELS[s] })) });
  } catch (err) {
    console.error("productionTracker", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
