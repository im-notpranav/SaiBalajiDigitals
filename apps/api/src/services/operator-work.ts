import { prisma } from "../utils/prisma";
import { partSelect, syncItemCompletion } from "../utils/line-machines";
import { isOpenWork, machinesToFinish } from "../utils/operator-lines";
import { isPrintable } from "../utils/redo";

/** The machines an operator works. */
export const machineIdsOf = async (userId: number) =>
  (await prisma.operatorMachine.findMany({ where: { user_id: userId }, select: { machine_id: true } })).map((m) => m.machine_id);

export type Finished =
  | { ok: false; status: number; message: string }
  /** `produced`: this very press finished the whole line. `repeated`: they had completed it before. */
  | { ok: true; nowComplete: boolean; produced: boolean; repeated?: boolean };

const no = (status: number, message: string): Finished => ({ ok: false, status, message });

/**
 * An operator marks a line complete straight from their list (owner, 2026-12-29): there is no start
 * before it, and whoever presses is the one recorded. The line is locked meanwhile, so of two
 * operators on the same machine only one completes it. On a line with several machines they finish
 * one machine's part, and `machineId` says which when they work more than one of them.
 *
 * `started_at` is filled with the same moment when nobody started the line, so the reports that read
 * it still find the line and who made it. The work counts as given when it reached the machine.
 */
export async function finishOwnLine(user: { id: number }, itemId: number, myMachines: number[], machineId?: number): Promise<Finished> {
  return prisma.$transaction(async (tx): Promise<Finished> => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    await tx.$queryRaw`SELECT id FROM "OrderItem" WHERE id = ${itemId} FOR UPDATE`;
    const line = await tx.orderItem.findUnique({
      where: { id: itemId },
      include: {
        order: { select: { status: true, cancelled_at: true } },
        orderStore: { select: { no_printing: true } },
        assignments: { include: { user: { select: { name: true } } } },
        parts: { select: partSelect, orderBy: { machine_id: "asc" } },
      },
    });
    if (!line) return no(404, "Line item not found");

    const mine = line.assignments.find((a) => a.user_id === user.id);
    const todo = machinesToFinish(line, { ...line.order, no_printing: line.orderStore.no_printing }, user.id, myMachines);
    const picked = machineId ? todo.filter((m) => m === machineId) : todo;

    if (picked.length === 0) {
      const part = line.parts.find((p) => (machineId ? p.machine_id === machineId : myMachines.includes(p.machine_id)));
      // Pressed twice by the same person: it is done, and nobody is told again.
      if (part ? part.completed_at && part.started_by === user.id : mine?.completed) return { ok: true, nowComplete: line.production_completed, produced: false, repeated: true };
      const reach = part ? part.started_by === user.id || myMachines.includes(part.machine_id) : !!line.machine_id && myMachines.includes(line.machine_id);
      if (!reach && (machineId || !mine)) return no(403, "This line is not yours or on your machines.");
      const other = part?.starter?.name ?? line.assignments.map((a) => a.user.name).join(", ");
      if (part?.completed_at || line.production_completed || line.installed_at) return no(409, `${other || "Another operator"} already completed this line.`);
      if (!isPrintable(line)) return no(400, line.redo_state === "PENDING" ? "This line waits for the admin's approval." : "This line is not to be printed.");
      if (!isOpenWork(line.order, line)) return no(400, line.order.cancelled_at ? "This order is cancelled." : "This order is closed.");
      if (part?.returned_at || line.returned_at) return no(409, "This line was sent to the Production Executive.");
      if (other) return no(409, `${other} has this line.`);
      return no(400, "There is nothing to complete on this line.");
    }
    if (line.is_flagged) return no(400, "This item is flagged as mistaken — an admin must resolve the flag before it can be completed.");

    const begun = line.parts.filter((p) => p.started_by === user.id && picked.includes(p.machine_id)).map((p) => p.machine_id);
    const finishing = machineId || picked.length === 1 ? picked : begun;
    if (finishing.length === 0) {
      const names = line.parts.filter((p) => picked.includes(p.machine_id)).map((p) => p.machine.name).join(" and ");
      return no(400, `This line is on ${names}. Complete each machine from My Queue.`);
    }

    const now = new Date();
    const parts = line.parts.filter((p) => finishing.includes(p.machine_id));
    for (const p of parts) {
      const { count } = await tx.orderItemMachine.updateMany({
        where: { order_item_id: itemId, machine_id: p.machine_id, completed_at: null, started_by: p.started_by },
        data: { started_at: p.started_at ?? now, started_by: user.id, completed_at: now, returned_at: null },
      });
      if (count === 0) return no(409, "Another operator already has this line.");
    }
    // Someone still at work on another machine of the line has not finished with it.
    const left = await tx.orderItemMachine.count({ where: { order_item_id: itemId, started_by: user.id, completed_at: null } });
    const state = { completed: left === 0, completed_at: left === 0 ? now : null, confirmed_by: user.id, confirmation_reason: null };
    await tx.orderItemAssignment.upsert({
      where: { order_item_id_user_id: { order_item_id: itemId, user_id: user.id } },
      create: { order_item_id: itemId, user_id: user.id, assigned_by: user.id, assigned_at: parts[0]?.assigned_at ?? line.machine_assigned_at ?? now, ...state },
      update: state,
    });
    await tx.orderItem.updateMany({ where: { id: itemId, started_at: null }, data: { started_at: now, started_by: user.id } });
    const nowComplete = await syncItemCompletion(tx, itemId);
    return { ok: true, nowComplete, produced: nowComplete && !line.production_completed };
  });
}
