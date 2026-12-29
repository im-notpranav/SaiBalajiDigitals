import type { OrderStatus, Prisma } from "@prisma/client";
import { CLOSED_STATUSES } from "./order-status";
import { WAITING_PART, isWaitingPart } from "./line-machines";
import { PRINTABLE, isPrintable, type RedoLine } from "./redo";

/**
 * What an operator has to make (owner, 2026-12-29): the lines on their machines and the lines given
 * to them are one list, with no start before completing. Every list, count and check of an
 * operator's open work reads from here, so they always agree.
 */

/**
 * Work made again goes on after the order is paid: warranty work always, a reprint until the order is
 * closed by hand. The order itself stays as it is. Read together with PRINTABLE, which holds back a
 * line still waiting for its approval.
 */
export const OPEN_WORK: Prisma.OrderItemWhereInput = {
  OR: [
    { order: { status: { notIn: CLOSED_STATUSES } } },
    { redo_state: { not: null }, order: { status: { not: "Completed" } } },
    { redo_kind: "WARRANTY", redo_state: "APPROVED" },
  ],
};
export const isOpenWork = (orderStatus: OrderStatus, line: RedoLine) =>
  !CLOSED_STATUSES.includes(orderStatus) ||
  (!!line.redo_state && orderStatus !== "Completed") ||
  (line.redo_kind === "WARRANTY" && line.redo_state === "APPROVED");

/** The lines this operator can complete now, as a query. */
export const operatorTodo = (userId: number): Prisma.OrderItemWhereInput => {
  const mine = { workedBy: { some: { user_id: userId } } };
  return {
    production_completed: false,
    installed_at: null,
    orderStore: { no_printing: false },
    AND: [
      PRINTABLE,
      OPEN_WORK,
      {
        OR: [
          { assignments: { some: { user_id: userId, completed: false } } },
          { machine: mine, returned_at: null, assignments: { none: {} }, parts: { none: {} } },
          { parts: { some: { machine: mine, ...WAITING_PART } } },
          { parts: { some: { started_by: userId, completed_at: null } } },
        ],
      },
    ],
  };
};

export interface TodoLine extends RedoLine {
  production_completed: boolean;
  installed_at: Date | null;
  returned_at: Date | null;
  machine_id: number | null;
  assignments: { user_id: number; completed: boolean }[];
  parts: { machine_id: number; started_at: Date | null; started_by: number | null; completed_at: Date | null; returned_at: Date | null }[];
}

/**
 * The machines this operator still has to finish the line on; null stands for a line given to them
 * with no machine. Empty when there is nothing for them to do. The same rule as `operatorTodo`.
 */
export function machinesToFinish(
  line: TodoLine,
  at: { status: OrderStatus; no_printing: boolean },
  userId: number,
  myMachines: number[],
): (number | null)[] {
  if (line.production_completed || line.installed_at || at.no_printing || !isPrintable(line) || !isOpenWork(at.status, line)) return [];
  const mine = line.assignments.find((a) => a.user_id === userId);
  if (line.parts.length > 0) {
    const own = line.parts.filter((p) => !p.completed_at && (p.started_by === userId || (isWaitingPart(p) && myMachines.includes(p.machine_id))));
    if (own.length > 0) return own.map((p) => p.machine_id);
    return mine && !mine.completed ? [null] : [];
  }
  if (mine) return mine.completed ? [] : [line.machine_id];
  return line.assignments.length === 0 && line.machine_id && !line.returned_at && myMachines.includes(line.machine_id) ? [line.machine_id] : [];
}
