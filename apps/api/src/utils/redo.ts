import type { Prisma, RedoKind } from "@prisma/client";

/**
 * Lines made again (owner, 2026-12-29). A reprint or warranty job is a new line pointing at the one
 * it redoes (`redo_of_id`). It bills nothing until approved. Approving a reprint makes the old line a
 * loss, so the order value does not move; a warranty line itself is the free one.
 */
export interface RedoLine {
  redo_kind?: string | null;
  redo_state?: string | null;
  is_transport?: boolean | null;
}

/** Waiting for the admin, or turned down: on no bill and in no total. */
export const redoUnbilled = (i: RedoLine) => i.redo_state === "PENDING" || i.redo_state === "REJECTED";

/** May be printed now. Only an urgent reprint goes ahead of its approval; transportation is never printed. */
export const isPrintable = (i: RedoLine) =>
  !i.is_transport && (!i.redo_state || i.redo_state === "APPROVED" || (i.redo_state === "PENDING" && i.redo_kind === "URGENT_REPRINT"));

/** The same rule as `isPrintable`, for a query. */
export const PRINTABLE: Prisma.OrderItemWhereInput = {
  is_transport: false,
  OR: [{ redo_state: null }, { redo_state: "APPROVED" }, { redo_state: "PENDING", redo_kind: "URGENT_REPRINT" }],
};

/** An urgent reprint not turned down comes first in every queue. */
export const isUrgent = (i: RedoLine) => i.redo_kind === "URGENT_REPRINT" && i.redo_state !== "REJECTED";

export const REPRINT_KINDS: RedoKind[] = ["REPRINT", "URGENT_REPRINT"];
export const isReprintRedo = (i: RedoLine) => i.redo_kind === "REPRINT" || i.redo_kind === "URGENT_REPRINT";

/** Warranty work: free, done beside the order, and never a reason to hold a store or a bill. */
export const isWarrantyRedo = (i: RedoLine) => i.redo_kind === "WARRANTY";

/** The old lines an approved reprint stands in for. The new line is printed and fitted in their place. */
export const replacedIds = (items: (RedoLine & { redo_of_id?: number | null })[]) =>
  new Set(items.filter((i) => i.redo_of_id && i.redo_state === "APPROVED" && isReprintRedo(i)).map((i) => i.redo_of_id!));

/**
 * The lines that decide whether a store is printed and installed, and what the client ordered:
 * not transportation, warranty work, a reprint waiting or turned down, or a line a reprint replaced.
 */
export function storeLines<T extends RedoLine & { id?: number; redo_of_id?: number | null }>(items: T[]): T[] {
  const replaced = replacedIds(items);
  return items.filter((i) => !i.is_transport && !isWarrantyRedo(i) && !redoUnbilled(i) && !(i.id && replaced.has(i.id)));
}

/** The lines a bill or a stage counts: the store's own, with the transportation. */
export const countedLines = <T extends RedoLine & { id?: number; redo_of_id?: number | null }>(items: T[]): T[] => [...storeLines(items), ...items.filter((i) => i.is_transport)];

/** Work made again that a team still has to fit, on a store that may be installed already. */
export const isRedoToFit = (i: RedoLine & { installed_at?: Date | string | null }) => i.redo_state === "APPROVED" && !i.installed_at;

/** The same rule as `storeLines`, for a query. */
export const STORE_LINE: Prisma.OrderItemWhereInput = {
  is_transport: false,
  AND: [
    { OR: [{ redo_state: null }, { redo_state: "APPROVED", redo_kind: { in: REPRINT_KINDS } }] },
    { redos: { none: { redo_state: "APPROVED", redo_kind: { in: REPRINT_KINDS } } } },
  ],
};

/** Lines with a request on them that waits for the admin: a line made again, or a remark proposed on a saved one. */
export const WAITING_REMARK: Prisma.OrderItemWhereInput = {
  OR: [{ redo_state: "PENDING" }, { remarks: { not: null }, remarks_confirmed: false, order: { status: { not: "Completed" } } }],
};

/** The fields `storeLines` and `isPrintable` read, for a select. */
export const redoSelect = { id: true, redo_of_id: true, redo_kind: true, redo_state: true, is_transport: true } as const;

/** The same rule for a line in hand, once its order's status is known. */
export const isWorkable = (orderStatus: string, i: RedoLine) =>
  isPrintable(i) && (orderStatus === "Active" || (!!i.redo_state && (orderStatus !== "Completed" || isWarrantyRedo(i))));

/** Warranty work approved and not fitted yet: the order shows "Warranty Work Open". */
export const isOpenWarranty = (i: RedoLine & { installed_at?: Date | string | null }) =>
  isWarrantyRedo(i) && i.redo_state === "APPROVED" && !i.installed_at;

/** Lines work may go on for: an active order's, a reprint's until its order is closed, and warranty work always. */
export const WORKABLE: Prisma.OrderItemWhereInput = {
  AND: [PRINTABLE, { OR: [{ order: { status: "Active" } }, { redo_state: { not: null }, order: { status: { not: "Completed" } } }, { redo_kind: "WARRANTY" }] }],
};
