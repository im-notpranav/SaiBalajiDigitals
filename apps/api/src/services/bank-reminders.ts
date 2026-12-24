/**
 * The morning bank balances (owner, 2026-12-24): after 09:30 India time, not on Sundays, the Cost
 * Control Manager is asked to enter each bank's balance. Once every bank has been entered that
 * day, the Admin gets one note with all of them. Safe to run often: both look for today's first.
 */
import { prisma } from "../utils/prisma";
import { withAnyRole, withRole } from "../utils/roles";
import { formatRupees } from "../utils/payment-workflow";
import { istDayStart, reminderTimeReached } from "./payment-reminders";

export const REMIND_TITLE = "Update the bank balances";
export const READY_TITLE = "Bank balances for today";
const SHOWN = 8;

const activeBanks = () =>
  prisma.bankAccount.findMany({ where: { status: "ACTIVE" }, select: { short_name: true, balance: true, balance_set_at: true }, orderBy: { short_name: "asc" } });

/** Those of `ids` without a note of this title since midnight. */
async function notToldToday(ids: number[], title: string, today: Date) {
  const told = await prisma.notification.findMany({ where: { title, user_id: { in: ids }, created_at: { gte: today } }, select: { user_id: true } });
  const done = new Set(told.map((n) => n.user_id));
  return ids.filter((id) => !done.has(id));
}

/** Asks for the balances not entered today; returns how many people were asked. */
export async function sendBankReminders(now = new Date()): Promise<number> {
  const today = istDayStart(now);
  const waiting = (await activeBanks()).filter((b) => !b.balance_set_at || b.balance_set_at < today);
  if (!waiting.length) return 0;
  const people = (role: "COST_CONTROL_MANAGER" | "ADMIN") => prisma.user.findMany({ where: { ...withRole(role), is_active: true, deleted_at: null }, select: { id: true } });
  let who = await people("COST_CONTROL_MANAGER");
  // The Admin stands in while there is no Cost Control Manager.
  if (!who.length) who = await people("ADMIN");
  const ids = await notToldToday(who.map((u) => u.id), REMIND_TITLE, today);
  if (!ids.length) return 0;
  const names = waiting.slice(0, SHOWN).map((b) => b.short_name).join(", ");
  const body = `Enter what is in ${waiting.length === 1 ? "this bank" : `these ${waiting.length} banks`} now: ${names}${waiting.length > SHOWN ? ` and ${waiting.length - SHOWN} more` : ""}.`;
  await prisma.notification.createMany({ data: ids.map((user_id) => ({ user_id, title: REMIND_TITLE, body, kind: "warning", link: "banks" })) });
  return ids.length;
}

/** Once every bank is entered today, tells the Admin side all the balances, one time a day. */
export async function tellAdminBalances(actorId: number, now = new Date()): Promise<number> {
  const today = istDayStart(now);
  const banks = await activeBanks();
  if (!banks.length || banks.some((b) => !b.balance_set_at || b.balance_set_at < today)) return 0;
  const admins = await prisma.user.findMany({ where: { ...withAnyRole(["ADMIN", "OPERATIONS_HEAD"]), is_active: true, deleted_at: null, id: { not: actorId } }, select: { id: true } });
  const ids = await notToldToday(admins.map((a) => a.id), READY_TITLE, today);
  if (!ids.length) return 0;
  const total = banks.reduce((sum, b) => sum + Number(b.balance ?? 0), 0);
  const listed = banks.slice(0, SHOWN).map((b) => `${b.short_name} ${formatRupees(Number(b.balance ?? 0))}`).join(", ");
  const body = `${formatRupees(Math.round(total * 100) / 100)} in all. ${listed}${banks.length > SHOWN ? ` and ${banks.length - SHOWN} more` : ""}.`;
  await prisma.notification.createMany({ data: ids.map((user_id) => ({ user_id, title: READY_TITLE, body, kind: "info", link: "banks" })) });
  return ids.length;
}

let timer: NodeJS.Timeout | null = null;

/** Checks every 15 minutes, like the other morning reminders. */
export function startBankReminders() {
  if (timer) return;
  const tick = () => {
    if (!reminderTimeReached(new Date())) return;
    sendBankReminders().catch((err) => console.error("Bank balance reminders failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}
