import type { Prisma } from "@prisma/client";

/**
 * Installation, line by line (owner, 2026-12-20). A line is installed on its own; a store is
 * installed when every line on it is, and only an installed store can be billed. The CSM may send
 * an installation back, with a reason, until the store is on a bill.
 */

type Tx = Prisma.TransactionClient;

/** A store's lines as the install checks need them. */
export interface InstallLine {
  id: number;
  installed_at: Date | null;
  production_completed: boolean;
  assignments: unknown[];
}

/** Why this line cannot be marked installed yet, or null. A direct-install store prints nothing. */
export function lineInstallBlocker(line: InstallLine, noPrinting: boolean): string | null {
  if (line.installed_at) return "This line is already installed.";
  if (!noPrinting && line.assignments.length > 0 && !line.production_completed) return "This line is still being printed.";
  return null;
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
  await tx.orderItem.updateMany({
    where: { order_store_id: storeId, installed_at: null, ...(itemIds ? { id: { in: itemIds } } : {}) },
    data: { installed_at: at, installed_by: by },
  });
  const open = await tx.orderItem.count({ where: { order_store_id: storeId, installed_at: null } });
  if (open > 0) return false;
  const { count } = await tx.orderStore.updateMany({
    where: { id: storeId, installed_at: null },
    data: { installed_at: at, installed_by: by, installed_auto: !!opts.auto, install_rejected_at: null, install_reject_reason: null },
  });
  return count > 0;
}

/**
 * Takes an installation back: one line, or the whole store. The store is no longer installed
 * either way, and a field job completed before now does not auto-install it again.
 */
export async function uninstall(tx: Tx, storeId: number, itemId: number | null, reason: string | null) {
  await tx.orderItem.updateMany({
    where: { order_store_id: storeId, ...(itemId ? { id: itemId } : {}) },
    data: { installed_at: null, installed_by: null },
  });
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
