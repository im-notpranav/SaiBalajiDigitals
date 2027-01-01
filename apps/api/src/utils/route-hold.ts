import type { Prisma } from "@prisma/client";
import { blocksCalendar, dayKey, findConflicts } from "./work-allocation";

/**
 * When the stop holding a route plan's calendar is cancelled, the next live stop takes the hold,
 * so the team's day still blocks other work. Skipped if that would clash with something.
 */
export async function passRouteHold(tx: Prisma.TransactionClient, planId: number, cancelledId: number) {
  const next = await tx.workJob.findFirst({
    where: { route_plan_id: planId, id: { not: cancelledId }, status: { not: "CANCELLED" } },
    orderBy: { route_seq: "asc" },
    include: { members: { select: { user_id: true } } },
  });
  if (!next || !next.allow_double_booking) return;
  const conflicts = await findConflicts(tx, {
    userIds: next.members.map((m) => m.user_id),
    start: dayKey(next.start_date),
    end: dayKey(next.end_date),
    excludeJobId: next.id,
  });
  if (conflicts.length) return;
  await tx.workJob.update({ where: { id: next.id }, data: { allow_double_booking: false } });
  await tx.workJobMember.updateMany({
    where: { job_id: next.id },
    data: { blocks_calendar: blocksCalendar({ status: next.status, allow_double_booking: false }) },
  });
}
