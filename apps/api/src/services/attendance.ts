import { prisma } from "../utils/prisma";
import { attendanceRound, remindToShare } from "./attendance-alerts";
import { notifyRole, notifyUser } from "./notifications.service";
import { closeMissedOvertime, OT_CLOSE_HOURS } from "./overtime";

/** A logout this long after the login still counts, so work past midnight does (owner, 2026-12-22). */
export const MAX_SESSION_HOURS = 20;

/** Tells the person and the Production Manager that an overtime was closed with 1 hour. */
export async function tellMissedOvertime(userId: number, name: string, day: Date) {
  const branch = (await prisma.user.findUnique({ where: { id: userId }, select: { branch_id: true } }))?.branch_id;
  const on = day.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  await Promise.all([
    notifyUser(userId, "Overtime logout missed", `You did not log out of your overtime on ${on}, so 1 hour is counted. Tell the Production Manager if that is wrong.`, "warning", null, "overtime"),
    notifyRole("OPERATION_MANAGER", "Overtime waiting for approval", `${name} did not log out of overtime on ${on}. 1 hour is counted; you can correct it before you approve.`, "warning", null, "overtime", branch),
  ]).catch((err) => console.error("[attendance] notify:", err));
}

/**
 * Closes logins with no logout: duty after 20 hours, which then counts as a half day until the
 * Admin approves the right time, and overtime after 12, which counts 1 hour (owner, 2026-12-27).
 * Runs from the timer, and before any attendance is read or added. The person hears of a missed
 * duty logout the next morning (services/attendance-alerts.ts).
 */
export async function closeMissedLogouts(now = new Date()): Promise<number> {
  const { count } = await prisma.attendance.updateMany({
    where: { kind: "DUTY", status: "OPEN", in_at: { lt: new Date(now.getTime() - MAX_SESSION_HOURS * 3_600_000) } },
    data: { status: "NO_LOGOUT" },
  });
  const late = await prisma.attendance.findMany({
    where: { kind: "OVERTIME", status: "OPEN", in_at: { lt: new Date(now.getTime() - OT_CLOSE_HOURS * 3_600_000) } },
    include: { user: { select: { name: true } } },
  });
  for (const { user, ...a } of late) {
    // One bad row must not stop the others, nor the login that called this.
    const closed = await prisma.$transaction((tx) => closeMissedOvertime(tx, a)).catch((err) => (console.error("[attendance] overtime:", err), false));
    if (closed) await tellMissedOvertime(a.user_id, user.name, a.day);
  }
  return count + late.length;
}

let timer: NodeJS.Timeout | null = null;

/** Every 15 minutes: missed logouts, overtime from the punches, and the alerts that are due. Every minute: whether the day's report is still to be shared, which has its own times. */
export function startAttendanceTimer() {
  if (timer) return;
  const tick = () =>
    void closeMissedLogouts()
      .catch((err) => console.error("[attendance] missed logouts:", err))
      .then(() => attendanceRound())
      .catch((err) => console.error("[attendance] round:", err));
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
  setInterval(() => void remindToShare().catch((err) => console.error("[attendance] reminder to share:", err)), 60_000).unref();
}
