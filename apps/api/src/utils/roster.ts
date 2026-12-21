import type { Prisma } from "@prisma/client";
import { withRole } from "./roles";

export class RosterConflict extends Error {
  readonly status = 409;
}

// Serialize roster changes across staff imports, edits, retirements and field tools.
// A role not yet staffed at setup need not be filled to make unrelated edits.
export async function guardRoster(tx: Prisma.TransactionClient, actorId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(19920333)`;
  await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(actorId)}, true), set_config('app.current_role', 'ADMIN', true)`;
  const essentials = ["ADMIN", "COST_CONTROL_MANAGER"] as const;
  const present = async (role: typeof essentials[number]) => !!await tx.user.findFirst({
    where: { ...withRole(role), is_active: true, deleted_at: null }, select: { id: true },
  });
  const before = await Promise.all(essentials.map(present));
  return async () => {
    for (const [i, role] of essentials.entries()) {
      if (before[i] && !(await present(role))) {
        const label = role === "ADMIN" ? "Admin" : "Cost Control Manager";
        throw new RosterConflict(`This is the only active ${label}. Add or activate another ${label} first.`);
      }
    }
  };
}
