import { prisma } from "../utils/prisma";
import { notifyRole } from "./notifications.service";

/** A logout this long after the login still counts, so work past midnight does (owner, 2026-12-22). */
export const MAX_SESSION_HOURS = 20;

/**
 * Marks logins with no logout after 20 hours. They count no hours until Cost Control enters the
 * logout time with a reason. Runs from the timer, and before any attendance is read or added.
 */
export async function closeMissedLogouts(now = new Date()): Promise<number> {
  const { count } = await prisma.attendance.updateMany({
    where: { status: "OPEN", in_at: { lt: new Date(now.getTime() - MAX_SESSION_HOURS * 3_600_000) } },
    data: { status: "NO_LOGOUT" },
  });
  if (count) {
    await notifyRole(
      "COST_CONTROL_MANAGER",
      "Missed logout",
      `${count} ${count === 1 ? "login has" : "logins have"} no logout. Enter the logout time so the hours count.`,
      "warning",
      null,
      "attendance",
    ).catch((err) => console.error("[attendance] notify:", err));
  }
  return count;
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
