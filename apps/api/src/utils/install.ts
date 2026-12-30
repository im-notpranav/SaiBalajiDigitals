import type { Prisma } from "@prisma/client";
import { STORE_LINE, WORKABLE } from "./redo";

/**
 * Installation, line by line (owner, 2026-12-20). A line is installed on its own; a store is
 * installed when every line on it is, and only an installed store can be billed. The CSM may send
 * an installation back, with a reason, until the store is on a bill.
 *
 * Transportation, warranty work, a reprint not approved and a line a reprint replaced never hold a
 * store back (owner, 2026-12-29): they are not marked with it, and it is installed without them.
 */

type Tx = Prisma.TransactionClient;

/** A store's lines as the install checks need them. */
export interface InstallLine {
  id: number;
  installed_at: Date | null;
  production_completed: boolean;
  assignments: unknown[];
  redo_state?: string | null;
}

/**
 * Why this line cannot be marked installed yet, or null. `skipProduction` is for a direct-install
 * store, which prints nothing, and for the order's CSM or an admin, who may install a line that is
 * still being made (owner, 2026-12-25).
 */
export function lineInstallBlocker(line: InstallLine, skipProduction: boolean): string | null {
  if (line.installed_at) return "This line is already installed.";
  // Work made again exists to be printed, so it holds even before a machine or an operator has it.
  if (!skipProduction && (line.assignments.length > 0 || !!line.redo_state) && !line.production_completed) return "This line is still being printed.";
  return null;
}

/** A line given only to others: nothing to make here, so it is installed at once (owner, 2026-12-25). */
export const OTHERS_LINE = {
  machine: { no_production: true },
  parts: { none: { machine: { no_production: false } } },
} satisfies Prisma.OrderItemWhereInput;

/**
 * Installs the order's lines given to others. A store whose installation was taken back is left to
 * the CSM. A line on Others and on a machine of ours too waits only for ours.
 */
export async function installOthers(tx: Tx, orderId: number) {
  await tx.orderItemMachine.updateMany({
    where: { orderItem: { order_id: orderId }, machine: { no_production: true }, completed_at: null },
    data: { completed_at: new Date(), returned_at: null },
  });
  const lines = await tx.orderItem.findMany({
    where: { order_id: orderId, installed_at: null, returned_at: null, AND: [OTHERS_LINE, WORKABLE], orderStore: { auto_install_undone_at: null } },
    select: { id: true, order_store_id: true },
  });
  const byStore = new Map<number, number[]>();
  for (const l of lines) byStore.set(l.order_store_id, [...(byStore.get(l.order_store_id) ?? []), l.id]);
  for (const [storeId, ids] of byStore) await installLines(tx, storeId, ids, null);
}

/** Work still open on lines being installed is closed as finished, and the order's history says so. */
const linesOf = (itemIds: number[] | null): Prisma.OrderItemWhereInput => (itemIds ? { id: { in: itemIds } } : STORE_LINE);

async function closeOpenWork(tx: Tx, storeId: number, itemIds: number[] | null, by: number | null, at: Date) {
  const open = await tx.orderItem.findMany({
    where: { order_store_id: storeId, installed_at: null, production_completed: false, assignments: { some: {} }, ...linesOf(itemIds) },
    select: { id: true, order_id: true, s_no: true, media: true, orderStore: { select: { store_name: true } } },
  });
  if (open.length === 0) return;
  const ids = open.map((i) => i.id);
  await tx.orderItemAssignment.updateMany({
    where: { order_item_id: { in: ids }, completed: false },
    data: { completed: true, completed_at: at, confirmed_by: by, confirmation_reason: "Marked installed during production" },
  });
  await tx.orderItemMachine.updateMany({ where: { order_item_id: { in: ids }, completed_at: null }, data: { completed_at: at, returned_at: null } });
  await tx.orderItem.updateMany({
    where: { id: { in: ids } },
    data: { production_completed: true, production_completed_at: at, returned_at: null, returned_reason: null, returned_by: null },
  });
  await tx.orderChangeLog.createMany({
    data: open.map((i) => ({
      order_id: i.order_id,
      order_item_id: i.id,
      changed_by: by,
      field_changed: "Installed during production",
      old_value: "In production",
      new_value: `Line ${i.s_no} (${i.media}), ${i.orderStore.store_name}: closed as finished and installed`,
    })),
  });
}

/**
 * Marks lines installed (all the store's open lines when `itemIds` is null), then the store too
 * once none is left open. Returns whether the store became installed.
 */
export async function installLines(
  tx: Tx,
  storeId: number,
  itemIds: number[] | null,
  by: number | null,
  opts: { auto?: boolean; at?: Date } = {},
): Promise<boolean> {
  const at = opts.at ?? new Date();
  await closeOpenWork(tx, storeId, itemIds, by, at);
  await tx.orderItem.updateMany({
    where: { order_store_id: storeId, installed_at: null, ...linesOf(itemIds) },
    data: { installed_at: at, installed_by: by },
  });
  // Lines that do not count for the store leave it as it is.
  if (itemIds && !(await tx.orderItem.count({ where: { id: { in: itemIds }, ...STORE_LINE } }))) return false;
  const open = await tx.orderItem.count({ where: { order_store_id: storeId, installed_at: null, ...STORE_LINE } });
  if (open > 0) return false;
  const { count } = await tx.orderStore.updateMany({
    where: { id: storeId, installed_at: null },
    data: { installed_at: at, installed_by: by, installed_auto: !!opts.auto, install_rejected_at: null, install_reject_reason: null },
  });
  return count > 0;
}

/**
 * A line added to an installed store still has to be made and fitted (owner, 2026-12-30), so the
 * store is open again until it is. Its other lines stay installed, and its bill stays as it is.
 */
export async function reopenForNewLines(tx: Tx, storeIds: number[]) {
  await tx.orderStore.updateMany({
    where: { id: { in: storeIds }, installed_at: { not: null } },
    data: { installed_at: null, installed_by: null, installed_auto: false, auto_install_undone_at: new Date() },
  });
}

/**
 * Takes an installation back: one line, or the whole store. The store is no longer installed
 * either way, and a field job completed before now does not auto-install it again.
 */
export async function uninstall(tx: Tx, storeId: number, itemId: number | null, reason: string | null) {
  await tx.orderItem.updateMany({
    where: { order_store_id: storeId, ...linesOf(itemId ? [itemId] : null) },
    data: { installed_at: null, installed_by: null },
  });
  if (itemId && !(await tx.orderItem.count({ where: { id: itemId, ...STORE_LINE } }))) return;
  const now = new Date();
  await tx.orderStore.update({
    where: { id: storeId },
    data: {
      installed_at: null,
      installed_by: null,
      installed_auto: false,
      auto_install_undone_at: now,
      ...(reason ? { install_rejected_at: now, install_reject_reason: reason } : {}),
    },
  });
}
