import type { Prisma } from "@prisma/client";
import { ownTimes } from "../utils/attendance-timing";
import { PayError } from "../utils/pay-error";
import { addDays, dayKey, parseDay, todayIST } from "../utils/work-allocation";
import { NEW_RULES_FROM } from "./day-rules";
import { lockPayroll, refusePaidDays } from "./payroll-month";

/**
 * Gives a person an own timing from a day on, or with null the one of their role again (owner,
 * 2027-01-02). The days before it keep what counted then. A later change that was planned is
 * replaced, as in the timing by role, and no day of an approved payroll month may change.
 */
export async function setOwnTiming(tx: Prisma.TransactionClient, userId: number, timing: { in: string; out: string } | null, day: string | null | undefined, by: number) {
  const today = todayIST();
  const from = day ?? today;
  // Also keeps two changes for one person apart.
  await lockPayroll(tx);
  const rows = await tx.personTiming.findMany({ where: { user_id: userId } });
  const same = (on: string) => JSON.stringify(ownTimes(rows, on)) === JSON.stringify(timing);
  if (same(from) && !rows.some((r) => dayKey(r.from_day) > from)) return;
  if (from < NEW_RULES_FROM) throw new PayError(400, "A person's own timing starts on 2 January 2027. Pick that day or a later one.");
  await refusePaidDays(tx, from, from > today ? from : today);
  await tx.personTiming.deleteMany({ where: { user_id: userId, from_day: { gte: parseDay(from) } } });
  if (same(addDays(from, -1))) return;
  await tx.personTiming.create({ data: { user_id: userId, from_day: parseDay(from), shift_in: timing?.in ?? null, shift_out: timing?.out ?? null, set_by: by } });
}
