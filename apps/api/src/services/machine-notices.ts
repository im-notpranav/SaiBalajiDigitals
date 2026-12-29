import { sizeText } from "../utils/line-money";
import { prisma } from "../utils/prisma";
import { withRole } from "../utils/roles";
import { isWaitingPart } from "../utils/line-machines";
import { OPEN_WORK } from "../utils/operator-lines";
import { PRINTABLE } from "../utils/redo";

/**
 * What operators hear about (owner, 2026-12-26): only work that reaches a machine they work. An
 * order with nothing for their machines sends them nothing.
 */

/** Line id to the machines it is waiting on. */
export type WaitingLines = Map<number, number[]>;

/** The lines of an order waiting on a machine, as the operators' queue shows them. */
export async function waitingLines(orderId: number): Promise<WaitingLines> {
  const lines = await prisma.orderItem.findMany({
    where: {
      order_id: orderId,
      production_completed: false,
      installed_at: null,
      AND: [PRINTABLE, OPEN_WORK],
      orderStore: { no_printing: false },
    },
    select: { id: true, machine_id: true, returned_at: true, assignments: { select: { id: true }, take: 1 }, parts: true },
  });
  const out: WaitingLines = new Map();
  for (const l of lines) {
    const on = l.parts.length
      ? l.parts.filter(isWaitingPart).map((p) => p.machine_id)
      : l.machine_id && !l.returned_at && l.assignments.length === 0
        ? [l.machine_id]
        : [];
    if (on.length) out.set(l.id, on);
  }
  return out;
}

/**
 * Tells the operators of each machine about the lines that have joined its queue since `before`
 * (waitingLines() taken before the change; leave it out for a new order). One notice per operator,
 * however many of their machines got work. A failure is logged and never undoes the change itself.
 */
export async function notifyNewMachineWork(orderId: number, before: WaitingLines = new Map()): Promise<void> {
  try {
    const added: WaitingLines = new Map();
    for (const [id, machines] of await waitingLines(orderId)) {
      const fresh = machines.filter((m) => !before.get(id)?.includes(m));
      if (fresh.length) added.set(id, fresh);
    }
    if (added.size === 0) return;

    const [order, lines, machines] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { order_no: true } }),
      prisma.orderItem.findMany({
        where: { id: { in: [...added.keys()] } },
        select: { id: true, s_no: true, media: true, width_inches: true, height_inches: true, qty: true },
        orderBy: { id: "asc" },
      }),
      prisma.machine.findMany({
        where: { id: { in: [...new Set([...added.values()].flat())] }, no_production: false },
        select: {
          id: true,
          name: true,
          workedBy: { where: { user: { is_active: true, deleted_at: null, ...withRole("PRODUCTION") } }, select: { user_id: true } },
        },
        orderBy: [{ sort_order: "asc" }, { name: "asc" }],
      }),
    ]);

    const machinesOfUser = new Map<number, typeof machines>();
    for (const m of machines) {
      for (const { user_id } of m.workedBy) machinesOfUser.set(user_id, [...(machinesOfUser.get(user_id) ?? []), m]);
    }
    const data = [...machinesOfUser].map(([user_id, mine]) => {
      const theirs = lines.filter((l) => added.get(l.id)!.some((id) => mine.some((m) => m.id === id)));
      const names = mine.map((m) => m.name).join(", ");
      const shown = theirs
        .slice(0, 3)
        .map((l) => `#${l.s_no} — ${l.media} (${sizeText(l.width_inches, l.height_inches)}, qty ${Number(l.qty)})`)
        .join("; ");
      const more = theirs.length > 3 ? ` and ${theirs.length - 3} more` : "";
      return {
        user_id,
        title: `${theirs.length} line${theirs.length === 1 ? "" : "s"} on ${names} for ${order.order_no}`,
        body: `Waiting in the ${names} queue: ${shown}${more}.`,
        kind: "info",
        order_id: orderId,
        link: `order/${orderId}`,
      };
    });
    if (data.length) await prisma.notification.createMany({ data });
  } catch (err) {
    console.error("notifyNewMachineWork", err);
  }
}
