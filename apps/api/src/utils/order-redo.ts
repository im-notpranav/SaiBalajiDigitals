import type { OrderItem, Prisma, RedoKind } from "@prisma/client";
import { lockFinance } from "./finance-guard";
import { installOthers } from "./install";
import { machinesOf } from "./line-machines";
import { recomputeOrderStatus } from "./order-derive";
import { isConfirmedLoss } from "./order-totals";
import { isReprintRedo, isWarrantyRedo, redoUnbilled } from "./redo";

/**
 * Reprint, urgent reprint and warranty work (owner, 2026-12-29). Asking makes a new line at once,
 * a copy of the one it redoes, that bills nothing while it waits.
 *
 *  - Reprint approved: the old line becomes a loss and the new one takes its place on the bill, as
 *    it stands at that moment, so the order's value does not move.
 *  - Warranty approved: the old line stays as it is and the new one is the free one. A closed order
 *    stays closed; nothing on it is worked out again.
 *  - Rejected: the new line goes. If its printing had begun it stays, as wasted work.
 *
 * A request made before this rule is a remark on the old line itself, and is still decided there.
 */

type Tx = Prisma.TransactionClient;

export class RedoRefused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const REDO_DECIDED = "Someone else has already decided this request. Reload to see the answer.";

/** The line remarks that make a new line. */
export const redoKindOf = (remark: string | null | undefined, urgent?: boolean | null): RedoKind | null =>
  remark === "Reprint" ? (urgent ? "URGENT_REPRINT" : "REPRINT") : remark === "UnderWarranty" ? "WARRANTY" : null;
/** The remark a redo line answers to: what the approvals are sorted by. */
export const remarkOfRedo = (kind: string) => (kind === "WARRANTY" ? "UnderWarranty" : "Reprint");
export const REDO_LABEL: Record<string, string> = { REPRINT: "Reprint", URGENT_REPRINT: "Urgent Reprint", WARRANTY: "Under Warranty" };

const REMARK_WAITING = "Another request is waiting on this line. Decide that one first.";
const clear = { remarks_other_text: null, adjustment_amount: null, original_amount: null };
const NO_LOW_RATE = {
  low_rate_state: null, low_rate_asked: null, low_rate_standard: null, low_rate_by: null, low_rate_at: null, low_rate_decided_by: null, low_rate_decided_at: null, low_rate_reason: null,
};

/** Asks for a line to be made again. Returns the new line, waiting for its approval. */
export async function askRedo(tx: Tx, itemId: number, kind: RedoKind, reason: string | null, userId: number): Promise<OrderItem> {
  const head = await tx.orderItem.findUnique({ where: { id: itemId }, select: { order_id: true } });
  if (!head) throw new RedoRefused(404, "Item not found");
  await lockFinance(tx, head.order_id);
  const line = await tx.orderItem.findUniqueOrThrow({
    where: { id: itemId },
    include: { parts: true, redos: { select: { redo_kind: true, redo_state: true, s_no: true } }, order: { select: { status: true, is_lump_sum: true, is_general: true, merged_into_id: true } } },
  });
  if (line.is_transport) throw new RedoRefused(400, "Transportation is not printed, so it cannot be made again.");
  if (line.order.is_general || line.order.is_lump_sum) throw new RedoRefused(400, "This order has no lines to make again.");
  if (line.order.merged_into_id) throw new RedoRefused(400, "This order was merged into another one. Ask on that order.");
  if (line.order.status === "Completed" && kind !== "WARRANTY") throw new RedoRefused(400, "This order is closed.");
  if (redoUnbilled(line)) throw new RedoRefused(409, line.redo_state === "PENDING" ? "This line is itself waiting for approval." : "This line was rejected. Ask on the line it was made for.");
  const waiting = line.redos.find((r) => r.redo_state === "PENDING");
  if (waiting) throw new RedoRefused(409, `A ${REDO_LABEL[waiting.redo_kind!]} request is already waiting on this line (line ${waiting.s_no}).`);
  const replaced = line.redos.find((r) => r.redo_state === "APPROVED" && isReprintRedo(r));
  if (replaced) throw new RedoRefused(409, `Line ${replaced.s_no} was printed in place of this one. Ask on that line.`);
  if (isWarrantyRedo(line) && kind !== "WARRANTY") throw new RedoRefused(400, "This is warranty work. Ask for Under Warranty again if it must be redone.");
  if (line.remarks && !line.remarks_confirmed) throw new RedoRefused(409, REMARK_WAITING);
  if (kind !== "WARRANTY" && isConfirmedLoss(line)) throw new RedoRefused(409, "This line is already off the bill, so it cannot be reprinted in its place.");
  if (line.rate_requested != null) throw new RedoRefused(409, "A rate change on this line waits for approval. Decide that one first.");

  const last = await tx.orderItem.aggregate({ where: { order_store_id: line.order_store_id }, _max: { s_no: true } });
  const made = await tx.orderItem.create({
    data: {
      order_id: line.order_id,
      order_store_id: line.order_store_id,
      s_no: (last._max.s_no ?? 0) + 1,
      media: line.media,
      po_number: line.po_number,
      width_inches: line.width_inches,
      height_inches: line.height_inches,
      qty: line.qty,
      total_sft: line.total_sft,
      rate: line.rate,
      amount: line.amount,
      per_piece: line.per_piece,
      machine_id: line.machine_id,
      redo_of_id: line.id,
      redo_kind: kind,
      redo_state: "PENDING",
      redo_reason: reason,
      redo_by: userId,
      redo_at: new Date(),
    },
  });
  // The database gives a new line its line item's own machines; this one takes the old line's.
  const machines = machinesOf(line);
  if (machines.length) {
    await tx.orderItemMachine.deleteMany({ where: { order_item_id: made.id } });
    if (machines.length > 1) await tx.orderItemMachine.createMany({ data: machines.map((machine_id) => ({ order_item_id: made.id, machine_id })) });
  }
  await tx.orderChangeLog.create({
    data: { order_id: line.order_id, order_item_id: made.id, changed_by: userId, field_changed: `${REDO_LABEL[kind]} asked`, old_value: `Line ${line.s_no} (${line.media})`, new_value: `Line ${made.s_no}: ${reason || "no reason given"}`.slice(0, 500) },
  });
  return tx.orderItem.findUniqueOrThrow({ where: { id: made.id } });
}

/** The waiting line, locked with its order, or a refusal when it was decided meanwhile. */
async function lockWaiting(tx: Tx, itemId: number) {
  const head = await tx.orderItem.findUnique({ where: { id: itemId }, select: { order_id: true } });
  if (!head) throw new RedoRefused(409, REDO_DECIDED);
  await lockFinance(tx, head.order_id);
  const line = await tx.orderItem.findUnique({
    where: { id: itemId },
    include: { redoOf: { include: { assignments: { select: { id: true } } } }, assignments: { select: { id: true } }, parts: true, order: { select: { status: true } } },
  });
  if (!line || line.redo_state !== "PENDING") throw new RedoRefused(409, REDO_DECIDED);
  return line;
}

const decided = (userId: number, note: string | null | undefined, at: Date) => ({ redo_decided_by: userId, redo_decided_at: at, redo_note: note || null });

/** Approves a waiting line. Returns it with the status the order now has. */
export async function approveRedo(tx: Tx, itemId: number, userId: number, note?: string | null): Promise<{ item: OrderItem; status: string }> {
  const line = await lockWaiting(tx, itemId);
  const at = new Date();
  const setter = { remarks_set_at: line.redo_at ?? at, remarks_set_by: line.redo_by, remarks_confirmed: true, remarks_confirmed_at: at, remarks_confirmed_by: userId };

  if (line.redo_kind === "WARRANTY") {
    const item = await tx.orderItem.update({
      where: { id: itemId },
      data: { redo_state: "APPROVED", ...decided(userId, note, at), ...clear, remarks: "UnderWarranty", remarks_other_text: line.redo_reason, ...setter },
    });
    // Free work beside the order: its status, bills and money are not worked out again.
    await installOthers(tx, line.order_id);
    return { item, status: line.order.status };
  }

  if (line.order.status === "Completed") throw new RedoRefused(409, "This order is closed. Reject this reprint, or reopen the order first.");
  const old = line.redoOf;
  if (!old) throw new RedoRefused(409, "The line this reprint was for is no longer on the order. Reject it.");
  if (old.remarks && !old.remarks_confirmed) throw new RedoRefused(409, REMARK_WAITING);
  if (old.rate_requested != null) throw new RedoRefused(409, "A rate change on the old line waits for approval. Decide that one first.");
  // The new line takes over everything the old one was billed by, as it is now.
  const item = await tx.orderItem.update({
    where: { id: itemId },
    data: {
      redo_state: "APPROVED",
      ...decided(userId, note, at),
      ...(old.media !== line.media ? { media: old.media } : {}),
      po_number: old.po_number,
      width_inches: old.width_inches,
      height_inches: old.height_inches,
      qty: old.qty,
      total_sft: old.total_sft,
      rate: old.rate,
      amount: old.amount,
      per_piece: old.per_piece,
      remarks: old.remarks,
      remarks_other_text: old.remarks_other_text,
      adjustment_amount: old.adjustment_amount,
      original_amount: old.original_amount,
      remarks_set_at: old.remarks_set_at,
      remarks_set_by: old.remarks_set_by,
      remarks_confirmed: old.remarks_confirmed,
      remarks_confirmed_at: old.remarks_confirmed_at,
      remarks_confirmed_by: old.remarks_confirmed_by,
      low_rate_state: old.low_rate_state,
      low_rate_asked: old.low_rate_asked,
      low_rate_standard: old.low_rate_standard,
      low_rate_by: old.low_rate_by,
      low_rate_at: old.low_rate_at,
      low_rate_decided_by: old.low_rate_decided_by,
      low_rate_decided_at: old.low_rate_decided_at,
      low_rate_reason: old.low_rate_reason,
    },
  });
  await tx.orderItem.update({
    where: { id: old.id },
    data: { ...clear, ...NO_LOW_RATE, remarks: "Reprint", remarks_other_text: line.redo_reason, ...setter },
  });
  // Nobody finishes a line that is being printed again: it leaves the queues.
  if (!old.production_completed && !old.installed_at) {
    await tx.orderItemAssignment.updateMany({ where: { order_item_id: old.id, completed: false }, data: { completed: true, completed_at: at, confirmed_by: userId, confirmation_reason: "Reprinted" } });
    await tx.orderItemMachine.updateMany({ where: { order_item_id: old.id, completed_at: null }, data: { completed_at: at, returned_at: null } });
    await tx.orderItem.update({ where: { id: old.id }, data: { production_completed: true, production_completed_at: at, returned_at: null, returned_reason: null, returned_by: null } });
  }
  await tx.orderChangeLog.create({
    data: { order_id: line.order_id, order_item_id: itemId, changed_by: userId, field_changed: `${REDO_LABEL[line.redo_kind!]} approved`, old_value: `Line ${old.s_no} (${old.media})`, new_value: `Line ${line.s_no} takes its place on the bill` },
  });
  return { item, status: await recomputeOrderStatus(tx, line.order_id) };
}

/** Turns a waiting line down. `kept` when its printing had begun, so it stays as wasted work. */
export async function rejectRedo(tx: Tx, itemId: number, userId: number, note?: string | null): Promise<{ kept: boolean; order_id: number }> {
  const line = await lockWaiting(tx, itemId);
  const begun =
    !!line.started_at || line.production_completed || !!line.installed_at || line.assignments.length > 0 || line.parts.some((p) => p.started_at || p.completed_at);
  if (begun) await tx.orderItem.update({ where: { id: itemId }, data: { redo_state: "REJECTED", ...decided(userId, note, new Date()) } });
  else await tx.orderItem.delete({ where: { id: itemId } });
  await tx.orderChangeLog.create({
    data: {
      order_id: line.order_id,
      order_item_id: line.redo_of_id,
      changed_by: userId,
      field_changed: `${REDO_LABEL[line.redo_kind!]} rejected`,
      old_value: `Line ${line.s_no} (${line.media})`,
      new_value: `${begun ? "Kept as wasted: its printing had begun" : "Removed"}${note ? `. ${note}` : ""}`.slice(0, 500),
    },
  });
  return { kept: begun, order_id: line.order_id };
}
