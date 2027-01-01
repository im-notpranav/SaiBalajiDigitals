import type { OrderItem, Prisma, RedoKind } from "@prisma/client";
import { currentFinance, lockFinance } from "./finance-guard";
import { installOthers } from "./install";
import { machinesOf } from "./line-machines";
import { lineMoney, sizeProblem } from "./line-money";
import { nameKey } from "./lookups";
import type { lowRateCheck } from "./low-rate";
import { deriveStatus, recomputeOrderStatus } from "./order-derive";
import { clearClosure } from "./order-reopen";
import { isClosed } from "./order-status";
import { computeTotals, isConfirmedLoss, itemBillable } from "./order-totals";
import { isReprintRedo, isWarrantyRedo, redoUnbilled } from "./redo";
import type { ReprintItem } from "./validators";

/**
 * Reprint, urgent reprint and warranty work (owner, 2026-12-29). Asking makes a new line at once,
 * with the requested specifications, that bills nothing while it waits.
 *
 *  - Reprint approved: the old line becomes a loss and the new one takes its place on the bill
 *    at its own price. A change to a closed order's value reopens it for Accounts.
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

/** Keep the saved unit for the same item. A different item must be active in the Master Library. */
async function replacementFields(tx: Tx, line: OrderItem, input: ReprintItem) {
  const same = nameKey(input.media) === nameKey(line.media);
  const media = same ? line : await tx.media.findFirst({
    where: { name: { equals: input.media, mode: "insensitive" }, is_active: true },
    select: { name: true, per_piece: true, is_transport: true },
  });
  if (!media) throw new RedoRefused(400, "Choose an active line item from the Master Library.");
  if (media.is_transport || nameKey(input.media) === "transportation") throw new RedoRefused(400, "Transportation cannot be a reprint.");
  const { width_inches: width, height_inches: height, qty, rate } = input;
  const problem = sizeProblem({ media: input.media, width, height }, media.per_piece);
  if (problem) throw new RedoRefused(400, problem);
  const figures = lineMoney({ width, height, qty, rate, per_piece: media.per_piece });
  if (figures.total_sft >= 1e8 || figures.amount >= 1e8 || figures.amount <= 0)
    throw new RedoRefused(400, "Check the size, quantity and rate. The reprint amount must be positive and fit on the order.");
  return { ...input, media: "name" in media ? media.name : line.media, per_piece: media.per_piece, ...figures };
}

/** Asks for a line to be made again. Returns the new line, waiting for its approval. */
export async function askRedo(tx: Tx, itemId: number, kind: RedoKind, reason: string | null, userId: number, replacement?: ReprintItem): Promise<OrderItem> {
  const head = await tx.orderItem.findUnique({ where: { id: itemId }, select: { order_id: true } });
  if (!head) throw new RedoRefused(404, "Item not found");
  await lockFinance(tx, head.order_id);
  const line = await tx.orderItem.findUniqueOrThrow({
    where: { id: itemId },
    include: { parts: true, redos: { select: { redo_kind: true, redo_state: true, s_no: true } }, order: { select: { status: true, is_lump_sum: true, is_general: true, merged_into_id: true, cancelled_at: true } } },
  });
  if (line.order.cancelled_at) throw new RedoRefused(400, "This order is cancelled.");
  if (line.is_transport) throw new RedoRefused(400, "Transportation is not printed, so it cannot be made again.");
  if (line.order.is_general || line.order.is_lump_sum) throw new RedoRefused(400, "This order has no lines to make again.");
  if (line.order.merged_into_id) throw new RedoRefused(400, "This order was merged into another one. Ask on that order.");
  if (line.order.status === "Completed" && kind !== "WARRANTY" && !replacement) throw new RedoRefused(400, "Request a reprint with its replacement line on this closed order.");
  if (redoUnbilled(line)) throw new RedoRefused(409, line.redo_state === "PENDING" ? "This line is itself waiting for approval." : "This line was rejected. Ask on the line it was made for.");
  const waiting = line.redos.find((r) => r.redo_state === "PENDING");
  if (waiting) throw new RedoRefused(409, `A ${REDO_LABEL[waiting.redo_kind!]} request is already waiting on this line (line ${waiting.s_no}).`);
  const replaced = line.redos.find((r) => r.redo_state === "APPROVED" && isReprintRedo(r));
  if (replaced) throw new RedoRefused(409, `Line ${replaced.s_no} was printed in place of this one. Ask on that line.`);
  if (isWarrantyRedo(line) && kind !== "WARRANTY") throw new RedoRefused(400, "This is warranty work. Ask for Under Warranty again if it must be redone.");
  if (line.remarks && !line.remarks_confirmed) throw new RedoRefused(409, REMARK_WAITING);
  if (kind !== "WARRANTY" && isConfirmedLoss(line)) throw new RedoRefused(409, "This line is already off the bill, so it cannot be reprinted in its place.");
  if (line.rate_requested != null) throw new RedoRefused(409, "A rate change on this line waits for approval. Decide that one first.");

  const fields = replacement ? await replacementFields(tx, line, replacement) : {
    media: line.media, width_inches: line.width_inches, height_inches: line.height_inches, qty: line.qty,
    total_sft: line.total_sft, rate: line.rate, amount: line.amount, per_piece: line.per_piece,
  };
  // An admin's plain reprint is billed exactly as the old line is, with any amount change already approved on it.
  const billedAs = replacement || kind === "WARRANTY" ? {} : {
    remarks: line.remarks, remarks_other_text: line.remarks_other_text, adjustment_amount: line.adjustment_amount, original_amount: line.original_amount,
    remarks_set_at: line.remarks_set_at, remarks_set_by: line.remarks_set_by,
    remarks_confirmed: line.remarks_confirmed, remarks_confirmed_at: line.remarks_confirmed_at, remarks_confirmed_by: line.remarks_confirmed_by,
  };
  const sameMedia = fields.media === line.media;
  const last = await tx.orderItem.aggregate({ where: { order_store_id: line.order_store_id }, _max: { s_no: true } });
  const made = await tx.orderItem.create({
    data: {
      order_id: line.order_id,
      order_store_id: line.order_store_id,
      s_no: (last._max.s_no ?? 0) + 1,
      ...fields,
      ...billedAs,
      po_number: line.po_number,
      machine_id: sameMedia ? line.machine_id : null,
      redo_of_id: line.id,
      redo_kind: kind,
      redo_state: "PENDING",
      redo_reason: reason,
      redo_by: userId,
      redo_at: new Date(),
    },
  });
  // The database gives a new line its line item's own machines. Only a repeat of the same media takes the old line's.
  const machines = sameMedia ? machinesOf(line) : [];
  if (machines.length) {
    await tx.orderItemMachine.deleteMany({ where: { order_item_id: made.id } });
    if (machines.length > 1) await tx.orderItemMachine.createMany({ data: machines.map((machine_id) => ({ order_item_id: made.id, machine_id })) });
  }
  await tx.orderChangeLog.create({
    data: { order_id: line.order_id, order_item_id: made.id, changed_by: userId, field_changed: `${REDO_LABEL[kind]} asked`, old_value: `Line ${line.s_no} (${line.media})`, new_value: `Line ${made.s_no} (${made.media}): ${reason || "no reason given"}`.slice(0, 500) },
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
    include: { redoOf: true, assignments: { select: { id: true } }, parts: true, order: { select: { status: true, merged_into_id: true } } },
  });
  if (!line || line.redo_state !== "PENDING") throw new RedoRefused(409, REDO_DECIDED);
  return line;
}

const decided = (userId: number, note: string | null | undefined, at: Date) => ({ redo_decided_by: userId, redo_decided_at: at, redo_note: note || null });

/** Approves a waiting line. Returns it with the status the order now has. */
export async function approveRedo(
  tx: Tx, itemId: number, userId: number, note?: string | null, checkRate?: Awaited<ReturnType<typeof lowRateCheck>>,
): Promise<{ item: OrderItem; status: string; reconciliation?: { before: number; after: number; reopened: boolean } }> {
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

  if (line.order.merged_into_id) throw new RedoRefused(409, "This order was merged. Request the reprint on the combined order.");
  const old = line.redoOf;
  if (!old || old.order_id !== line.order_id || old.order_store_id !== line.order_store_id)
    throw new RedoRefused(409, "The line this reprint was for is no longer on this store. Reject it.");
  if (old.remarks && !old.remarks_confirmed) throw new RedoRefused(409, REMARK_WAITING);
  if (isConfirmedLoss(old) || redoUnbilled(old)) throw new RedoRefused(409, "The original line is already off the bill. Reject this reprint.");
  if (old.rate_requested != null) throw new RedoRefused(409, "A rate change on the old line waits for approval. Decide that one first.");
  // Keep the requested production details and price, including work already printed urgently.
  // Only an unchanged item and rate carry the existing rate decision.
  const sameRate = old.media === line.media && old.per_piece === line.per_piece && old.rate.equals(line.rate);
  const rateDecision = sameRate ? {
    low_rate_state: old.low_rate_state,
    low_rate_asked: old.low_rate_asked,
    low_rate_standard: old.low_rate_standard,
    low_rate_by: old.low_rate_by,
    low_rate_at: old.low_rate_at,
    low_rate_decided_by: old.low_rate_decided_by,
    low_rate_decided_at: old.low_rate_decided_at,
    low_rate_reason: old.low_rate_reason,
  } : checkRate?.(line.media, Number(line.rate));
  const item = await tx.orderItem.update({
    where: { id: itemId },
    data: {
      redo_state: "APPROVED",
      ...decided(userId, note, at),
      po_number: old.po_number,
      ...rateDecision,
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
    data: { order_id: line.order_id, order_item_id: itemId, changed_by: userId, field_changed: `${REDO_LABEL[line.redo_kind!]} approved`, old_value: `Line ${old.s_no} (${old.media})`, new_value: `Line ${line.s_no} (${item.media}) takes its place on the bill` },
  });
  const closed = isClosed(line.order.status);
  // Lines given to others install by themselves, whichever way the status is worked out below.
  await installOthers(tx, line.order_id);
  if (itemBillable(old) !== itemBillable(item)) {
    // Compare actual totals under the finance lock, including whole-order adjustments and the zero floor.
    const order = await currentFinance(tx, line.order_id);
    const previous = order.items.map((i) => i.id === old.id ? old : i.id === item.id ? line : i);
    const before = computeTotals(previous, order.adjustments).total_amount;
    const after = computeTotals(order.items, order.adjustments).total_amount;
    if (before !== after && (closed || order.invoices.length)) {
      // Reconciliation must not issue a cash bill, apply advances or change past invoices.
      const next = deriveStatus({ ...order, status: "Active" });
      const status = closed && next === "PaymentReceived" ? "Pending" : next;
      if (closed) {
        const reason = `Reprint of line ${old.s_no} changed the order value from ₹${before} to ₹${after}.`;
        if (!await clearClosure(tx, order, userId, reason, status)) throw new RedoRefused(409, REDO_DECIDED);
      } else if (status !== order.status) {
        await tx.order.update({ where: { id: order.id }, data: { status } });
      }
      return { item, status, reconciliation: { before, after, reopened: closed } };
    }
  }
  return { item, status: closed ? line.order.status : await recomputeOrderStatus(tx, line.order_id) };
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
