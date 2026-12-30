import { isPrintable, storeLines } from "../utils/redo";
import { sizeText } from "../utils/line-money";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { OPEN_STATUSES } from "../utils/order-status";
import { currentStage } from "../utils/order-stage";
import { isGiven } from "../utils/given-lines";
import { OTHERS_LINE } from "../utils/install";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { ageingDays, DAY_MS, dayWindow, istDay } from "../services/day-sheet";
import { stageOf } from "./day-sheets.controller";

/**
 * Overdue tasks (owner, 2026-12-26): every open order more than 15 days old, the stage it is stuck
 * in, and what the Production Manager needs to move it on from the same page. No money figures.
 */
export const OVERDUE_AFTER_DAYS = 15;

/** Open orders dated before the last 15 days, whatever financial year they are in. */
const overdueWhere = (): Prisma.OrderWhereInput => ({
  status: { in: OPEN_STATUSES },
  merged_into_id: null,
  date: { lt: new Date(dayWindow(istDay(new Date())).start.getTime() - OVERDUE_AFTER_DAYS * DAY_MS) },
});

const include = {
  stores: { select: { id: true, s_no: true, store_name: true, location: true, no_printing: true, installed_at: true }, orderBy: { s_no: "asc" as const } },
  items: { include: { assignments: { select: { id: true, assigned_at: true } } }, orderBy: { s_no: "asc" as const } },
  invoices: true,
  workJobs: { where: { status: { in: ["ASSIGNED" as const, "STARTED" as const, "HOLD" as const] } }, select: { id: true } },
} satisfies Prisma.OrderInclude;

/** GET /api/overdue-tasks, the oldest order first. */
export const listOverdueTasks = async (_req: Request, res: Response) => {
  try {
    const [orders, others] = await Promise.all([
      prisma.order.findMany({ where: overdueWhere(), include, orderBy: [{ date: "asc" }, { id: "asc" }] }),
      // Lines given to others are not made here, so they never wait for a machine.
      prisma.orderItem.findMany({ where: { ...OTHERS_LINE, order: overdueWhere() }, select: { id: true } }),
    ]);
    const outside = new Set(others.map((i) => i.id));
    const today = istDay(new Date());
    return res.json({
      after_days: OVERDUE_AFTER_DAYS,
      orders: orders.map((o) => {
        const storeOf = new Map(o.stores.map((s) => [s.id, s]));
        const toMake = o.items.filter((i) => isPrintable(i) && !i.production_completed && !i.installed_at && !outside.has(i.id) && !storeOf.get(i.order_store_id)?.no_printing);
        const active = o.status === "Active";
        return {
          id: o.id,
          order_no: o.order_no,
          branch_id: o.branch_id,
          client_name: o.client_name,
          csm: o.creator_name,
          date: o.date,
          days: ageingDays(o.date, null, today),
          stage: stageOf(o),
          stage_since: currentStage(o)?.since ?? null,
          locations: [...new Set(o.stores.map((s) => s.location))].join(", "),
          stores_total: o.stores.length,
          stores_open: active ? o.stores.filter((s) => !s.installed_at).map((s) => ({ id: s.id, s_no: s.s_no, store_name: s.store_name, location: s.location })) : [],
          lines_total: storeLines(o.items).length,
          lines_to_make: active ? toMake.length : 0,
          lines_flagged: active ? toMake.filter((i) => i.is_flagged).length : 0,
          lines_no_machine: active
            ? toMake
                .filter((i) => !isGiven(i))
                .map((i) => ({ id: i.id, label: `${storeOf.get(i.order_store_id)?.store_name ?? "Store"}, line ${i.s_no}: ${i.media}, ${sizeText(i.width_inches, i.height_inches, "")} in, qty ${Number(i.qty)}` }))
            : [],
          open_jobs: o.workJobs.length,
        };
      }),
    });
  } catch (err) {
    console.error("listOverdueTasks", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/overdue-tasks/count, for the menu. */
export const countOverdueTasks = async (_req: Request, res: Response) => {
  try {
    return res.json({ count: await prisma.order.count({ where: overdueWhere() }) });
  } catch (err) {
    console.error("countOverdueTasks", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const remindSchema = z.object({ message: z.string().trim().max(500, "Keep the message under 500 characters.").optional().nullable() });

/** Who an order waits on at each stage: a team, and whether its CSM is told as well. */
const WAITS_ON = {
  unassigned: { role: "PRODUCTION_MANAGER", team: "the Production Executive" },
  production: { role: "PRODUCTION_MANAGER", team: "the Production Executive" },
  installation: { role: null, team: null },
  billing: { role: "ACCOUNTS", team: "Accounts" },
  payment: { role: "ACCOUNTS", team: "Accounts" },
} as const;
const STAGE_WORDS = { unassigned: "waiting for a machine", production: "in production", installation: "waiting for installation", billing: "waiting for its bill", payment: "waiting for payment" } as const;

/** POST /api/overdue-tasks/:id/remind {message?}: tells whoever the order waits on, and notes it on the order. */
export const remindOverdueTask = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const parsed = remindSchema.safeParse(req.body ?? {});
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid order." });
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const user = req.user!;
  try {
    const order = await prisma.order.findFirst({ where: { ...overdueWhere(), id }, include });
    if (!order) return res.status(404).json({ message: "This order is not overdue any more. Refresh the list." });
    const stage = stageOf(order);
    // An order with no lines yet waits for its CSM to fill it, not for production.
    const { role, team } = order.items.length ? WAITS_ON[stage] : WAITS_ON.installation;
    const days = ageingDays(order.date, null, istDay(new Date()));
    const title = `Overdue: ${order.order_no}`;
    const state = order.items.length ? STAGE_WORDS[stage] : "waiting for its stores and lines";
    const body = `${user.name}: ${order.order_no} is ${days} days old and ${state}.${parsed.data.message ? ` ${parsed.data.message}` : ""}`;
    if (role) await notifyRole(role, title, body, "warning", order.id);
    const toCsm = !!order.created_by && order.created_by !== user.id;
    if (toCsm) await notifyUser(order.created_by!, title, body, "warning", order.id);
    const told = [team, toCsm ? order.creator_name : null].filter((t): t is string => !!t);
    if (!told.length) return res.status(400).json({ message: "This order has no CSM to remind." });
    await prisma.orderNote.create({
      data: {
        order_id: order.id,
        body: `Overdue reminder sent to ${told.join(" and ")}.${parsed.data.message ? ` ${parsed.data.message}` : ""}`,
        author_id: user.id,
        author_name: user.name,
        author_role: user.role as Prisma.OrderNoteUncheckedCreateInput["author_role"],
      },
    });
    return res.json({ told });
  } catch (err) {
    console.error("remindOverdueTask", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
