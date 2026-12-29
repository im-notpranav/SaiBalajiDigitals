/**
 * Work goes to machines, not to operators (owner, 2026-12-22). A line is given to production once
 * it is on a machine, or once an operator has taken it. A line sent back waits for a machine
 * again, and a line already installed waits for nothing.
 *
 * Load `machine_id`, `returned_at` and `installed_at` with the line: without them only lines an
 * operator has started are counted.
 */
import { isPrintable, storeLines, type RedoLine } from "./redo";

export interface GivenLine extends RedoLine {
  id?: number;
  redo_of_id?: number | null;
  assignments?: readonly unknown[] | null;
  machine_id?: number | null;
  returned_at?: Date | string | null;
  installed_at?: Date | string | null;
}

export const isGiven = (line: GivenLine) =>
  isPrintable(line) &&
  ((line.assignments?.length ?? 0) > 0 || (!!line.machine_id && !line.returned_at && !line.installed_at));

/**
 * An order's lines given to production, leaving out stores that need no printing and lines the
 * order does not wait for (utils/redo.ts, storeLines).
 */
export function givenLines<L extends GivenLine & { order_store_id?: number | null }>(order: {
  items?: L[] | null;
  stores?: { id?: number; no_printing?: boolean | null }[] | null;
}): L[] {
  const direct = new Set((order.stores ?? []).filter((s) => s.no_printing).map((s) => s.id));
  return storeLines(order.items ?? []).filter((i) => isGiven(i) && !((i.assignments?.length ?? 0) === 0 && direct.has(i.order_store_id ?? -1)));
}
