/**
 * Lead alerts (owner, 2026-12-27), between 09:30 and 20:00 India time and not on Sundays:
 * - a lead past a stage's limit: its CSM and the Operations Head, once per stage and round;
 * - a follow-up date that has come: the lead's CSM, once per date.
 */
import { prisma } from "../utils/prisma";
import { getSetting } from "../utils/app-settings";
import { OPEN_LEAD, STAGES, istToday, lateWhere, leadOverseers, type StageKey } from "../utils/leads";
import { notifyUser } from "./notifications.service";
import { reminderTimeReached } from "./payment-reminders";

const LATE_TEXT: Record<StageKey, string> = {
  assign: "has no CSM yet",
  follow_up: "has had no follow-up yet",
  proposal: "has had no quotation or Recce yet",
  order: "has no order yet",
};
const limitText = (hours: number) => (hours >= 48 && hours % 24 === 0 ? `${hours / 24} days` : `${hours} hours`);

/** Sends what is due; returns how many leads were alerted for being late. Safe to run often. */
export async function sendLateLeadAlerts(now = new Date()): Promise<number> {
  const limits = await getSetting("lead_tat_limits");
  const hours: Record<StageKey, number> = {
    assign: limits.assign_hours,
    follow_up: limits.follow_up_hours,
    proposal: limits.proposal_days * 24,
    order: limits.order_days * 24,
  };
  let heads: number[] | null = null;
  let sent = 0;
  for (const stage of STAGES) {
    const due = { AND: [lateWhere(stage, limits, now), { NOT: { late_alerted: { has: stage } } }] };
    const leads = await prisma.lead.findMany({ where: due, select: { id: true, lead_no: true, company_name: true, csm_user_id: true, created_by: true, csm: { select: { name: true } } }, take: 200 });
    for (const l of leads) {
      // Marked first, so a second server or run cannot send it again.
      const mine = await prisma.lead.updateMany({ where: { AND: [{ id: l.id }, due] }, data: { late_alerted: { push: stage } } });
      if (!mine.count) continue;
      heads ??= await leadOverseers();
      // Nobody has it yet: its Telecaller can still give it to a CSM.
      const who = new Set([...heads, l.csm_user_id ?? l.created_by]);
      const body = `${l.company_name} ${LATE_TEXT[stage]}, past the limit of ${limitText(hours[stage])}.${l.csm ? ` CSM: ${l.csm.name}.` : ""}`;
      await Promise.all([...who].map((id) => notifyUser(id, `Late lead: ${l.lead_no}`, body, "warning", null, `lead/${l.id}`).catch(() => undefined)));
      sent++;
    }
  }
  return sent;
}

/** Reminds each CSM of the follow-ups whose date has come; returns how many. */
export async function sendFollowUpReminders(now = new Date()): Promise<number> {
  const today = istToday(now);
  const leads = await prisma.lead.findMany({
    where: { status: { in: OPEN_LEAD }, csm_user_id: { not: null }, next_follow_up: { lte: today } },
    select: { id: true, lead_no: true, company_name: true, contact_name: true, mobile: true, csm_user_id: true, next_follow_up: true, reminded_for: true },
  });
  let sent = 0;
  for (const l of leads) {
    if (l.reminded_for && +l.reminded_for === +l.next_follow_up!) continue;
    const mine = await prisma.lead.updateMany({
      where: { id: l.id, next_follow_up: l.next_follow_up, OR: [{ reminded_for: null }, { reminded_for: { not: l.next_follow_up! } }] },
      data: { reminded_for: l.next_follow_up },
    });
    if (!mine.count) continue;
    await notifyUser(l.csm_user_id!, `Follow up today: ${l.lead_no}`, `${l.company_name}: contact ${l.contact_name} on ${l.mobile}.`, "warning", null, `lead/${l.id}`).catch(() => undefined);
    sent++;
  }
  return sent;
}

/** From the morning reminders' time until 20:00 India time. */
export const leadAlertTime = (now: Date) => reminderTimeReached(now) && new Date(+now + 330 * 60_000).getUTCHours() < 20;

let timer: NodeJS.Timeout | null = null;

/** Checks every 15 minutes, like the other reminders. */
export function startLeadAlerts() {
  if (timer) return;
  const tick = () => {
    if (!leadAlertTime(new Date())) return;
    sendLateLeadAlerts().catch((err) => console.error("Late lead alerts failed:", err?.message ?? err));
    sendFollowUpReminders().catch((err) => console.error("Lead follow-up reminders failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}

/** The lead became an order: its Telecaller, its CSM and whoever oversees leads hear of it. */
export async function tellLeadConverted(leadId: number, orderNo: string, by: number): Promise<void> {
  try {
    const l = await prisma.lead.findUnique({ where: { id: leadId }, select: { lead_no: true, company_name: true, created_by: true, csm_user_id: true } });
    if (!l) return;
    const who = new Set([l.created_by, l.csm_user_id, ...(await leadOverseers())]);
    await Promise.all(
      [...who]
        .filter((id): id is number => !!id && id !== by)
        .map((id) => notifyUser(id, `Lead converted: ${l.lead_no}`, `${l.company_name} is now order ${orderNo}.`, "success", null, `lead/${leadId}`)),
    );
  } catch (err) {
    console.error("tellLeadConverted", err);
  }
}
