import type { Order, OrderItem } from "@sb-oms/shared-types";
import { isLossRemark } from "./constants";

/**
 * Lines made again and transportation (owner, 2026-12-29). Same rules as the API's
 * apps/api/src/utils/redo.ts; change both together.
 */
type Line = Pick<OrderItem, "id" | "redo_of_id" | "redo_kind" | "redo_state" | "is_transport" | "installed_at">;

/** Waiting for the admin, or turned down: on no bill and in no total. */
export const redoUnbilled = (i: Line) => i.redo_state === "PENDING" || i.redo_state === "REJECTED";
export const isWarranty = (i: Line) => i.redo_kind === "WARRANTY";

/** The old lines an approved reprint stands in for: the new line is fitted in their place. */
export const replacedIds = (items: Line[]) =>
  new Set(items.filter((i) => i.redo_of_id && i.redo_state === "APPROVED" && !isWarranty(i)).map((i) => i.redo_of_id));

/** The lines that decide whether a store is printed and installed. */
export function storeLines<T extends Line>(items: T[]): T[] {
  const replaced = replacedIds(items);
  return items.filter((i) => !i.is_transport && !isWarranty(i) && !redoUnbilled(i) && !replaced.has(i.id));
}

/** Approved replacement work still needs fitting, even on a closed order. */
export const isRedoToFit = (i: Line) => i.redo_state === "APPROVED" && !i.installed_at;

/** Both CSM entry points offer the same original lines, including installed ones. */
export function reprintableLines(order: Order & { is_lump_sum?: boolean; is_general?: boolean }) {
  if (order.is_lump_sum || order.is_general || order.merged_into_id || order.merged_into_no || order.cancelled_at) return [];
  const lines = order.items ?? [];
  const unavailable = replacedIds(lines);
  for (const i of lines) if (i.redo_state === "PENDING") unavailable.add(i.redo_of_id);
  return lines.filter((i) =>
    i.id && !unavailable.has(i.id) && !i.is_transport && !isWarranty(i) && !redoUnbilled(i) &&
    i.rate_requested == null && (!i.remarks || (i.remarks_confirmed && !isLossRemark(i.remarks))),
  );
}

export const hasOpenWarranty = (order: { items?: Line[] | null }) => (order.items ?? []).some((i) => isWarranty(i) && i.redo_state === "APPROVED" && !i.installed_at);

export const REDO_LABEL = { REPRINT: "Reprint", URGENT_REPRINT: "Urgent Reprint", WARRANTY: "Under Warranty" } as const;

/** A line item named for a recce, e.g. "Recce Charges": its line is a Recce order by itself. */
export const isRecceItem = (media: string) => /\brec(c|k)[eiy]\b/i.test(media);
export const RECCE_REASON = "Recce line item";
