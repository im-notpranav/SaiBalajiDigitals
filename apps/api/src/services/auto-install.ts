import { isGiven } from "../utils/given-lines";
import { redoSelect, storeLines } from "../utils/redo";
import { lockFinance } from "../utils/finance-guard";
/**
 * Auto-install (role review D18, 2026-12-11). When a field job has been completed for 48
 * hours and the CSM has still not marked its stores installed, the system marks them, flags
 * them "auto", and tells the CSM and Accounts. The CSM can undo it until the order's first
 * bill (undoAutoInstall in orders.controller).
 *
 * Which stores: those linked to the job; a job with no linked stores counts only when its
 * order has exactly one store. A store installs only when it has production work and all of
 * it is done, the same rule as installing by hand. Jobs completed more than 14 days ago are
 * left alone, so switching this on does not sweep up old orders; and a store whose auto-install
 * the CSM undid is not installed again unless a job completes after the undo.
 */
import { prisma } from "../utils/prisma";
import { recomputeOrderStatus } from "../utils/order-derive";
import { installLines } from "../utils/install";
import { notifyRole, notifyUser } from "./notifications.service";

export const AUTO_INSTALL_AFTER_MS = 48 * 3_600_000;
export const AUTO_INSTALL_LOOKBACK_MS = 14 * 86_400_000;

/** Installs what is due; returns how many stores it marked. Safe to run often. */
export async function autoInstallDue(now = new Date()): Promise<number> {
  const jobs = await prisma.workJob.findMany({
    where: {
      status: "COMPLETED",
      completed_at: { lte: new Date(now.getTime() - AUTO_INSTALL_AFTER_MS), gte: new Date(now.getTime() - AUTO_INSTALL_LOOKBACK_MS) },
      order: { status: "Active", is_lump_sum: false },
    },
    select: {
      completed_at: true,
      order_id: true,
      stores: { select: { order_store_id: true } },
      order: { select: { _count: { select: { stores: true } }, stores: { select: { id: true }, take: 2 } } },
    },
  });

  // Each store with the latest completion among its jobs.
  const due = new Map<number, Date>();
  for (const j of jobs) {
    const storeIds = j.stores.length > 0 ? j.stores.map((s) => s.order_store_id) : j.order?._count.stores === 1 ? [j.order.stores[0]!.id] : [];
    for (const id of storeIds) {
      const prev = due.get(id);
      if (!prev || j.completed_at! > prev) due.set(id, j.completed_at!);
    }
  }
  if (due.size === 0) return 0;

  const stores = await prisma.orderStore.findMany({
    where: { id: { in: [...due.keys()] }, installed_at: null, order: { status: "Active" } },
    select: {
      id: true,
      store_name: true,
      order_id: true,
      auto_install_undone_at: true,
      no_printing: true,
      items: { select: { ...redoSelect, production_completed: true, machine_id: true, returned_at: true, installed_at: true, assignments: { select: { id: true }, take: 1 } } },
    },
  });
  const ready = stores.filter((s) => {
    const undone = s.auto_install_undone_at;
    if (undone && undone >= due.get(s.id)!) return false;
    // A direct-install store has nothing to print (2026-12-13).
    if (s.no_printing) return true;
    // Everything printed must be finished; a store with nothing to print installs too, since
    // only installed stores bill (owner, 2026-12-20).
    return storeLines(s.items).filter((i) => isGiven(i) || (!!i.redo_state && !i.installed_at)).every((i) => i.production_completed);
  });
  if (ready.length === 0) return 0;

  const byOrder = new Map<number, typeof ready>();
  for (const s of ready) byOrder.set(s.order_id, [...(byOrder.get(s.order_id) ?? []), s]);

  let marked = 0;
  for (const [orderId, list] of byOrder) {
    const status = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, orderId);
      // Cancelled between the list above and the lock: nothing to install.
      if (await tx.order.count({ where: { id: orderId, cancelled_at: { not: null } } })) return null;
      for (const s of list) if (await installLines(tx, s.id, null, null, { auto: true, at: now })) marked += 1;
      return recomputeOrderStatus(tx, orderId);
    });
    if (!status) continue;
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, order_no: true, created_by: true } });
    if (!order) continue;
    const names = list.map((s) => s.store_name).join(", ");
    if (order.created_by)
      await notifyUser(
        order.created_by,
        `Marked installed: ${order.order_no}`,
        `${names} marked installed automatically, 48 hours after the field job was completed. Undo it on the order if the work is not done.`,
        "info",
        order.id,
      ).catch(() => {});
    if (status === "Installed")
      await notifyRole("ACCOUNTS", `Order ${order.order_no} installed — ready to bill`, `Marked installed automatically 48 hours after the field job.`, "success", order.id).catch(() => {});
  }
  return marked;
}

let timer: NodeJS.Timeout | null = null;

/** Checks every 15 minutes. */
export function startAutoInstall() {
  if (timer) return;
  const tick = () => {
    autoInstallDue().catch((err) => console.error("Auto-install failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 45_000).unref();
}
