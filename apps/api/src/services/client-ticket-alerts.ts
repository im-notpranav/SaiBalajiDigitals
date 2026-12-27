/**
 * Late alerts (owner, 2026-12-27), once each and at the same times of day as the lead alerts:
 * - a client's request nobody accepted in time: its CSMs and the Operations Head;
 * - a complaint not answered in time: the Super Admin only.
 */
import { prisma } from "../utils/prisma";
import { getSetting } from "../utils/app-settings";
import { KIND_LABEL, handlersOf, limitHours, ticketLink } from "../utils/client-tickets";
import { leadOverseers } from "../utils/leads";
import { leadAlertTime } from "./lead-alerts";
import { notifyUser } from "./notifications.service";

/** Sends what is due; returns how many were alerted. Safe to run often. */
export async function sendLateTicketAlerts(now = new Date()): Promise<number> {
  const limits = await getSetting("client_ticket_limits");
  let sent = 0;
  for (const complaint of [false, true]) {
    const hours = limitHours(complaint ? "COMPLAINT" : "REPAIR", limits);
    const due = {
      kind: complaint ? ("COMPLAINT" as const) : { not: "COMPLAINT" as const },
      status: "OPEN" as const,
      late_alerted_at: null,
      waiting_since: { lt: new Date(+now - hours * 3_600_000) },
    };
    const rows = await prisma.clientTicket.findMany({ where: due, include: { client: { select: { name: true } } }, take: 200 });
    for (const t of rows) {
      // Marked first, so a second server or run cannot send it again.
      const mine = await prisma.clientTicket.updateMany({ where: { ...due, id: t.id }, data: { late_alerted_at: now } });
      if (!mine.count) continue;
      const who = new Set([...(await handlersOf(t)), ...(complaint ? [] : await leadOverseers())]);
      const body = `${t.client.name}, ${KIND_LABEL[t.kind]}: ${complaint ? "not answered" : "not accepted"} within ${hours} hours.`;
      await Promise.all(
        [...who].map((id) => notifyUser(id, `Late ${complaint ? "complaint" : "request"}: ${t.ticket_no}`, body, "warning", null, ticketLink(t)).catch(() => undefined)),
      );
      sent++;
    }
  }
  return sent;
}

let timer: NodeJS.Timeout | null = null;

/** Checks every 15 minutes, like the other reminders. */
export function startClientTicketAlerts() {
  if (timer) return;
  const tick = () => {
    if (!leadAlertTime(new Date())) return;
    sendLateTicketAlerts().catch((err) => console.error("Late client request alerts failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}
