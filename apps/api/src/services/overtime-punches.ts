import { Prisma } from "@prisma/client";
import { acrossBranches } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { addDays, dayKey, isOvertimeOverlapViolation, parseDay, todayIST } from "../utils/work-allocation";
import { notifyRole } from "./notifications.service";
import { countedMinutes, entryTimes } from "./overtime";
import { staffDays } from "./staff-days";

/** Punches may reach us late, and a number may be matched to a person weeks after it first punched. */
const DAYS_BACK = 35;

/**
 * Overtime requests from the punches (owner, 2027-01-01): a night, work on a Sunday or a holiday, and
 * the time from 10 pm on a working day, once that day is over. Each waits for the Production Manager
 * or the Admin, as an overtime login does, and counts nothing until then. The same limits hold: 8
 * hours at most, and one begun before 9 pm on a day off stops counting at 9 pm.
 *
 * Running it again changes only what waits and nobody has touched: after a corrected day the hours
 * follow it. What was decided, or had its hours changed, stays. Returns how many are new.
 */
export async function requestPunchOvertime(only?: { key: string; day: string }): Promise<number> {
  const today = todayIST();
  const from = parseDay(only?.day ?? addDays(today, -DAYS_BACK));
  const to = parseDay(only ? addDays(only.day, 1) : today);
  return acrossBranches(async () => {
    const [people, entries, logins] = await Promise.all([
      staffDays(from, to, { csms: true }),
      prisma.overtimeEntry.findMany({ where: { from_punches: true, work_date: { gte: from, lt: to } } }),
      prisma.attendance.findMany({ where: { kind: "OVERTIME", day: { gte: from, lt: to } }, select: { user_id: true, day: true } }),
    ]);
    const made = new Map(entries.map((e) => [`${e.user_id ? `u${e.user_id}` : e.number} ${dayKey(e.work_date)}`, e]));
    // An overtime login on the phone already tells the same work.
    const onPhone = new Set(logins.map((l) => `u${l.user_id} ${dayKey(l.day)}`));
    /** How many are new, for each branch to hear of its own. */
    const fresh = new Map<number | "HEAD" | null, number>();
    for (const p of people) {
      // The Admin approves overtime and is not paid it.
      if (p.role === "ADMIN" || (only && p.key !== only.key)) continue;
      for (const { day, day_off, overtime_work: work } of p.days) {
        const at = `${p.key} ${day}`;
        const was = made.get(at);
        if (was && (was.status !== "PENDING" || was.edited_at)) continue;
        if (!work || onPhone.has(at)) {
          if (was) await prisma.overtimeEntry.deleteMany({ where: { id: was.id, status: "PENDING", edited_at: null } });
          continue;
        }
        const in_at = new Date(work.in_at);
        const times = entryTimes(in_at, countedMinutes({ in_at, day_off: !!day_off }, new Date(work.out_at)));
        if (was) {
          if (was.start_minute !== times.start_minute || was.minutes !== times.minutes) await prisma.overtimeEntry.updateMany({ where: { id: was.id, status: "PENDING", edited_at: null }, data: times });
          continue;
        }
        try {
          await prisma.overtimeEntry.create({
            data: { ...times, work_date: parseDay(day), from_punches: true, ...(p.user_id ? { user_id: p.user_id } : { number: p.key, branch_id: p.branch_id }) },
          });
          // Nobody in a branch sees the head office's own staff, so those are the Admin's.
          const whose = p.user_id && !p.branch_id ? "HEAD" : p.branch_id;
          fresh.set(whose, (fresh.get(whose) ?? 0) + 1);
        } catch (err) {
          // Already entered some other way, or by another run a moment ago.
          if (!isOvertimeOverlapViolation(err) && !(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
        }
      }
    }
    for (const [branch, count] of fresh)
      await notifyRole(branch === "HEAD" ? "ADMIN" : "OPERATION_MANAGER", "Overtime waiting for approval", `${count} ${count === 1 ? "entry" : "entries"} from the punches on the office machine.`, "info", null, "overtime", branch === "HEAD" ? null : branch).catch((err) => console.error("[overtime] notify:", err));
    return [...fresh.values()].reduce((sum, n) => sum + n, 0);
  });
}
