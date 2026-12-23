/**
 * Several machines on one line (owner, 2026-12-23). A line that needs more than one machine has a
 * row in OrderItemMachine for each of them, its "parts". All parts wait in their machines' queues
 * at once, an operator on each machine takes that part, and the line is produced only when every
 * part is finished. A line on one machine has no parts and works as before.
 *
 * `OrderItem.machine_id` stays one of the line's machines, so everything that only asks whether a
 * line is on a machine needs no change.
 */

export const MAX_MACHINES_PER_LINE = 10;

export const partSelect = {
  machine_id: true,
  assigned_at: true,
  started_at: true,
  started_by: true,
  completed_at: true,
  returned_at: true,
  machine: { select: { id: true, name: true } },
  starter: { select: { id: true, name: true } },
} as const;

/** A part an operator can start: nobody has it, it is not finished and was not sent back. */
export const WAITING_PART = { started_at: null, completed_at: null, returned_at: null } as const;
export const isWaitingPart = (p: { started_at: unknown; completed_at: unknown; returned_at: unknown }) =>
  !p.started_at && !p.completed_at && !p.returned_at;

/** Clears a line's "sent back by production" note. */
export const CLEAR_RETURN = { returned_reason: null, returned_at: null, returned_by: null };

/** The machines a line is on now. */
export const machinesOf = (line: { machine_id: number | null; parts: { machine_id: number }[] }) =>
  line.parts.length ? line.parts.map((p) => p.machine_id) : line.machine_id ? [line.machine_id] : [];

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Recompute an item's rollup flag: it is production-complete only when every assignment on it is
 * complete (and there is one), and, on a line with several machines, when every part is finished.
 */
export async function syncItemCompletion(tx: any, itemId: number): Promise<boolean> {
  const [assignments, parts] = await Promise.all([
    tx.orderItemAssignment.findMany({ where: { order_item_id: itemId } }),
    tx.orderItemMachine.findMany({ where: { order_item_id: itemId } }),
  ]);
  const allDone =
    assignments.length > 0 && assignments.every((a: any) => a.completed) && parts.every((p: any) => p.completed_at);
  const latest = [...assignments, ...parts]
    .map((a: any) => a.completed_at)
    .filter(Boolean)
    .sort((x: Date, y: Date) => y.getTime() - x.getTime())[0] ?? null;

  await tx.orderItem.update({
    where: { id: itemId },
    data: { production_completed: allDone, production_completed_at: allDone ? (latest ?? new Date()) : null },
  });
  return allDone;
}

/** Operators finished, or reopened, what they started on a line; `userIds` null means the whole line. */
export async function markParts(tx: any, itemId: number, userIds: number[] | null, completed: boolean, at = new Date()) {
  await tx.orderItemMachine.updateMany({
    where: {
      order_item_id: itemId,
      ...(userIds ? { started_by: { in: userIds } } : {}),
      completed_at: completed ? null : { not: null },
    },
    data: { completed_at: completed ? at : null, ...(completed ? { returned_at: null } : {}) },
  });
}

/** A line as setLineMachines needs it. */
export const lineMachinesInclude = {
  assignments: { select: { id: true, user_id: true, completed: true, assigned_at: true } },
  parts: true,
} as const;

interface MachineLine {
  id: number;
  machine_id: number | null;
  started_at: Date | null;
  returned_at: Date | null;
  assignments: { id: number; user_id: number; completed: boolean; assigned_at: Date }[];
  parts: { machine_id: number; started_at: Date | null; started_by: number | null; completed_at: Date | null; returned_at: Date | null }[];
}

/** Whether giving the line these machines changes anything. */
export const machinesChange = (line: MachineLine, target: number[]) =>
  !sameSet(machinesOf(line), target) || !!line.returned_at || line.parts.some((p) => p.returned_at);

/** Whether an operator has started on a machine the new list leaves out. */
export function losesRunningWork(line: MachineLine, target: number[]): boolean {
  if (line.parts.length === 0) {
    return line.assignments.some((a) => !a.completed) && !(line.machine_id && target.includes(line.machine_id));
  }
  return line.parts.some((p) => p.started_at && !p.completed_at && !target.includes(p.machine_id));
}

/**
 * Put a line on exactly these machines. A machine that stays keeps its operator and what is
 * already finished; a machine that goes takes its unfinished work with it. Sending the machines
 * the line already has takes the unfinished work back and queues it again.
 */
export async function setLineMachines(tx: any, line: MachineLine, targetIds: number[], at = new Date()): Promise<void> {
  const target = [...new Set(targetIds)];
  const before = machinesOf(line);
  const requeue = sameSet(before, target) && !line.returned_at;

  // What each machine has done so far. A line that was on one machine has its work on the line itself.
  type Work = { started_at: Date | null; started_by: number | null; completed_at: Date | null };
  const work = new Map<number, Work>();
  if (line.parts.length) {
    for (const p of line.parts) work.set(p.machine_id, { started_at: p.started_at, started_by: p.started_by, completed_at: p.completed_at });
  } else if (line.machine_id && line.assignments.length) {
    const first = line.assignments[0]!;
    work.set(line.machine_id, {
      started_at: line.started_at ?? first.assigned_at,
      started_by: first.user_id,
      completed_at: line.assignments.every((a) => a.completed) ? at : null,
    });
  }
  const kept = new Map<number, Work>();
  for (const id of target) {
    const w = work.get(id);
    if (w && (w.completed_at || (w.started_at && !requeue))) kept.set(id, w);
  }

  const running = [...kept.values()].filter((w) => !w.completed_at);
  // An operator stays only while they still have unfinished work on a machine that stays. With one
  // machine before, everyone on the line was on it.
  const keepUsers = line.parts.length
    ? running.map((w) => w.started_by).filter((x): x is number => x != null)
    : running.length
      ? line.assignments.map((a) => a.user_id)
      : [];
  await tx.orderItemAssignment.deleteMany({
    where: { order_item_id: line.id, completed: false, ...(keepUsers.length ? { user_id: { notIn: keepUsers } } : {}) },
  });

  await tx.orderItemMachine.deleteMany({ where: { order_item_id: line.id } });
  if (target.length > 1) {
    const assigned = new Map(line.parts.map((p: any) => [p.machine_id, p.assigned_at as Date]));
    await tx.orderItemMachine.createMany({
      data: target.map((machine_id) => ({
        order_item_id: line.id,
        machine_id,
        assigned_at: assigned.get(machine_id) ?? at,
        ...(kept.get(machine_id) ?? {}),
      })),
    });
  }
  const starts = [...kept.values()].filter((w) => w.started_at).sort((a, b) => a.started_at!.getTime() - b.started_at!.getTime());
  await tx.orderItem.update({
    where: { id: line.id },
    data: {
      machine_id: line.machine_id && target.includes(line.machine_id) ? line.machine_id : (target[0] ?? null),
      started_at: starts[0]?.started_at ?? null,
      started_by: starts[0]?.started_by ?? null,
      ...CLEAR_RETURN,
    },
  });
  await syncItemCompletion(tx, line.id);
}

/**
 * An operator sends a line back to the Production Executive. With several machines only their
 * machine's part comes off; the others carry on. `machineId` picks the part when it matters.
 */
export async function sendLineBack(
  tx: any,
  line: { id: number; parts: { machine_id: number; started_by: number | null; started_at: Date | null; completed_at: Date | null; returned_at: Date | null }[] },
  userId: number,
  reason: string,
  part?: { machine_id: number } | null,
): Promise<void> {
  const now = new Date();
  if (part) {
    await tx.orderItemMachine.update({
      where: { order_item_id_machine_id: { order_item_id: line.id, machine_id: part.machine_id } },
      data: { started_at: null, started_by: null, completed_at: null, returned_at: now },
    });
  }
  const mine = await tx.orderItemMachine.findMany({ where: { order_item_id: line.id, started_by: userId } });
  if (mine.length === 0) {
    await tx.orderItemAssignment.deleteMany({ where: { order_item_id: line.id, user_id: userId } });
  } else if (mine.every((p: any) => p.completed_at)) {
    // What they finished on another machine still counts.
    await tx.orderItemAssignment.updateMany({
      where: { order_item_id: line.id, user_id: userId, completed: false },
      data: { completed: true, completed_at: now },
    });
  }
  const left = await tx.orderItemAssignment.count({ where: { order_item_id: line.id } });
  await tx.orderItem.update({
    where: { id: line.id },
    data: {
      returned_reason: reason,
      returned_at: now,
      returned_by: userId,
      ...(left === 0 ? { started_at: null, started_by: null } : {}),
    },
  });
  await syncItemCompletion(tx, line.id);
}

/** The part of the line an operator would send back: the one they are on, else one waiting on their machines. */
export function partToSendBack<P extends { machine_id: number; started_by: number | null; started_at: Date | null; completed_at: Date | null; returned_at: Date | null }>(
  parts: P[],
  userId: number,
  myMachines: number[],
  machineId?: number | null,
): P | undefined {
  const pool = machineId ? parts.filter((p) => p.machine_id === machineId) : parts;
  return (
    pool.find((p) => p.started_by === userId && !p.completed_at) ??
    pool.find((p) => isWaitingPart(p) && myMachines.includes(p.machine_id))
  );
}
