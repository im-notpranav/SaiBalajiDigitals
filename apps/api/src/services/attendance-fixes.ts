import { attendanceMonth, monthSpan } from "../utils/attendance-month";
import { acrossBranches } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { addDays, dayKey, parseDay, todayIST } from "../utils/work-allocation";
import { plainNumber } from "./bio-people";
import { staffDays } from "./staff-days";

/** The first day that can still be corrected: last month may be put right, until its pay is made. */
export const firstOpenDay = (today = todayIST()) =>
  dayKey(monthSpan(attendanceMonth(addDays(dayKey(monthSpan(attendanceMonth(today)).from), -1))).from);

/**
 * Days with one of the two times missing, this month and the last, that nobody has asked about yet
 * (owner, 2027-01-01; a missing time in since 2027-01-02). Each is a half day until the Admin approves the right times.
 */
export async function daysToFix(csms: boolean) {
  const people = await staffDays(parseDay(firstOpenDay()), parseDay(addDays(todayIST(), 1)), { openToday: true, csms });
  return people
    .flatMap(({ days, ...person }) => days.filter((d) => (d.cut === "ONE_PUNCH" || (d.cut === "NO_IN" && d.days !== null)) && !d.asked).map((day) => ({ ...person, day })))
    .sort((a, b) => b.day.day.localeCompare(a.day.day) || a.name.localeCompare(b.name));
}

/** Numbers that punched in those months and are nobody's: in no list, so their days count for no one. */
export async function unknownNumbers() {
  return acrossBranches(async () => {
    const [seen, listed] = await Promise.all([
      prisma.bioPunch.groupBy({ by: ["number"], where: { day: { gte: parseDay(firstOpenDay()) } }, _max: { at: true }, _count: { _all: true } }),
      prisma.bioPerson.findMany({ where: { OR: [{ name: { not: null } }, { user_id: { not: null } }] }, select: { number: true } }),
    ]);
    const known = new Set(listed.map((p) => p.number));
    return seen
      .map((s) => ({ number: plainNumber(s.number), last_at: s._max.at!, punches: s._count._all }))
      .filter((s) => !known.has(s.number))
      .sort((a, b) => b.last_at.getTime() - a.last_at.getTime());
  });
}
