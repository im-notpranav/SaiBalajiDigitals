import { CSM_STAFF } from "../utils/csm-requests";
import { prisma } from "../utils/prisma";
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
 * logout time is entered, and overtime after 12, which counts 1 hour (owner, 2026-12-27). Runs from
 * the timer, and before any attendance is read or added.
 */
export async function closeMissedLogouts(now = new Date()): Promise<number> {
  const missed = { kind: "DUTY", status: "OPEN", in_at: { lt: new Date(now.getTime() - MAX_SESSION_HOURS * 3_600_000) } } as const;
  // A CSM's is for the Admin or Cost Control to correct; the CSM hears of it as well (owner, 2026-12-30).
  const csms = await prisma.attendance.findMany({ where: { ...missed, user: CSM_STAFF }, select: { id: true, user_id: true, day: true, user: { select: { name: true } } } });
  for (const a of csms) {
    const { count: closed } = await prisma.attendance.updateMany({ where: { id: a.id, status: "OPEN" }, data: { status: "NO_LOGOUT" } });
    if (!closed) continue;
    const on = a.day.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
    await Promise.all([
      notifyUser(a.user_id, "Missed logout", `You did not log out on ${on}, so it counts as a half day. Tell the Admin or Cost Control when you finished.`, "warning", null, "my-days"),
      ...(["ADMIN", "COST_CONTROL_MANAGER"] as const).map((role) => notifyRole(role, "Missed logout", `${a.user.name} did not log out on ${on}. It counts as a half day until you enter the time.`, "warning", null, "csm-attendance")),
    ]).catch((err) => console.error("[attendance] notify:", err));
  }
  const { count } = await prisma.attendance.updateMany({ where: { ...missed, user: { NOT: CSM_STAFF } }, data: { status: "NO_LOGOUT" } });
  if (count) {
    await notifyRole(
      "COST_CONTROL_MANAGER",
      "Missed logout",
      `${count} ${count === 1 ? "login has" : "logins have"} no logout and ${count === 1 ? "counts" : "count"} as a half day. Enter the logout time so that the hours count.`,
      "warning",
      null,
      "attendance",
    ).catch((err) => console.error("[attendance] notify:", err));
  }
  const late = await prisma.attendance.findMany({
    where: { kind: "OVERTIME", status: "OPEN", in_at: { lt: new Date(now.getTime() - OT_CLOSE_HOURS * 3_600_000) } },
    include: { user: { select: { name: true } } },
  });
  for (const { user, ...a } of late) {
    // One bad row must not stop the others, nor the login that called this.
    const closed = await prisma.$transaction((tx) => closeMissedOvertime(tx, a)).catch((err) => (console.error("[attendance] overtime:", err), false));
    if (closed) await tellMissedOvertime(a.user_id, user.name, a.day);
  }
  return csms.length + count + late.length;
}

let timer: NodeJS.Timeout | null = null;

/** Checks every 15 minutes. */
export function startAttendanceTimer() {
  if (timer) return;
  const tick = () => void closeMissedLogouts().catch((err) => console.error("[attendance] missed logouts:", err));
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}
