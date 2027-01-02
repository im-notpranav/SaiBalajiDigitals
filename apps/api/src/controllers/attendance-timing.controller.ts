import type { Request, Response } from "express";
import { z } from "zod";
import { NEW_RULES_FROM } from "../services/day-rules";
import { setOwnTiming } from "../services/own-timing";
import { lockPayroll, refusePaidDays } from "../services/payroll-month";
import { forgetSetting, getSetting, readSetting, setSetting } from "../utils/app-settings";
import { ownTimes, ownTimingAt, realDay, shiftProblem, timingOn, timingSchema } from "../utils/attendance-timing";
import { PayError } from "../utils/pay-error";
import { prisma } from "../utils/prisma";
import { dayKey, todayIST } from "../utils/work-allocation";

/**
 * The office timing by role, and of people who have their own (owner, 2027-01-02). The office reads
 * it, and only the Admin changes it. A change counts from the day the Admin picks, so no day before
 * it changes, and never in a month whose payroll is approved.
 */
const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof PayError) return res.status(err.status).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
/** Everyone with a timing of their own now, or with a change of it that is still to come. */
async function people(today: string) {
  const users = await prisma.user.findMany({
    where: { ownTimings: { some: {} }, deleted_at: null, is_active: true },
    select: { id: true, name: true, role: true, ownTimings: { orderBy: { from_day: "asc" } } },
    orderBy: { name: "asc" },
  });
  return users.flatMap(({ ownTimings: all, ...u }) => {
    const now = ownTimes(all, today);
    const coming = all.filter((t) => dayKey(t.from_day) > today).map((t) => ({ from: dayKey(t.from_day), timing: ownTimes([t], dayKey(t.from_day)) }));
    const since = ownTimingAt(all, today);
    return now || coming.length ? [{ ...u, now, since: now && since && dayKey(since.from_day), coming }] : [];
  });
}
const timing = async () => {
  const all = await getSetting("attendance_timing");
  const today = todayIST();
  // From before the first day of the new timing there is nothing else to show.
  return { now: timingOn(all, today), coming: all.filter((t) => t.from > today && t.from !== NEW_RULES_FROM), first: NEW_RULES_FROM, today, people: await people(today) };
};

/** GET /api/attendance/timing */
export const getTiming = async (_req: Request, res: Response) => {
  try {
    return res.json(await timing());
  } catch (err) {
    return fail(res, err, "getTiming");
  }
};

/** PUT /api/attendance/timing: every role's timing from `from` on. A later change that was planned is replaced too. */
export const saveTiming = async (req: Request, res: Response) => {
  try {
    const b = timingSchema.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the times." });
    const next = b.data;
    if (next.from < NEW_RULES_FROM) return res.status(400).json({ message: "The timing by role starts on 2 January 2027. Pick that day or a later one." });
    const today = todayIST();
    // No month is approved, and no other change is saved, between the check and the save.
    const saved = await prisma.$transaction(async (tx) => {
      await lockPayroll(tx);
      await refusePaidDays(tx, next.from, next.from > today ? next.from : today);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      const all = await readSetting("attendance_timing", tx);
      return setSetting("attendance_timing", [...all.filter((t) => t.from < next.from), next], req.user!.id, tx);
    }).catch((err) => {
      forgetSetting("attendance_timing");
      throw err;
    });
    if (!saved) return res.status(400).json({ message: "Check the times." });
    return res.json(await timing());
  } catch (err) {
    return fail(res, err, "saveTiming");
  }
};

const ownBody = z.object({ timing: z.object({ in: z.string(), out: z.string() }).nullable(), from: realDay.nullish() });

/** PUT /api/attendance/timing/people/:id { timing: { in, out } | null, from }: one person's own timing from a day on (today when left out), or the one of their role again. */
export const savePersonTiming = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const body = ownBody.safeParse(req.body);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(404).json({ message: "Person not found." });
    if (!body.success) return res.status(400).json({ message: body.error.issues[0]?.path[0] === "from" ? body.error.issues[0].message : "Give both times as hours and minutes." });
    const { timing: own, from } = body.data;
    const problem = own && shiftProblem(own);
    if (problem) return res.status(400).json({ message: problem });
    const person = await prisma.user.findFirst({ where: { id, deleted_at: null, role: { not: "CLIENT" } }, select: { id: true } });
    if (!person) return res.status(404).json({ message: "Person not found." });
    await prisma.$transaction(async (tx) => {
      // Who changed it, for the audit trigger.
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      await setOwnTiming(tx, id, own, from, req.user!.id);
    });
    return res.json(await timing());
  } catch (err) {
    return fail(res, err, "savePersonTiming");
  }
};
