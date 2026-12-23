/**
 * The daily nudge for bills a CSM has not sent (owner, 2026-12-23): after 09:30 India time, not on
 * Sundays, each CSM gets one note listing the bills that have waited two working days or more, and
 * the Admin gets one listing those that have waited five. A date the CSM promised pauses both until
 * it has passed. Safe to run often: it checks for today's note first.
 */
import { prisma } from "../utils/prisma";
import { withAnyRole } from "../utils/roles";
import { daysWithCsm, listBills, NUDGE_CSM_DAYS, promiseState, TELL_ADMIN_DAYS } from "../utils/bill-followup";
import { istDayStart, reminderTimeReached } from "./payment-reminders";

export const CSM_TITLE = "Bills Accounts is waiting for";
export const ADMIN_TITLE = "Bills held up with CSMs";

/** Writes today's notes; returns how many people got one. */
export async function sendBillNudges(now = new Date()): Promise<number> {
  const open = await prisma.billRequest.findMany({
    where: { status: { in: ["REQUESTED", "RETURNED"] } },
    select: {
      id: true, csm_id: true, created_at: true, returned_at: true, reminded_at: true, expected_on: true,
      csm: { select: { name: true, is_active: true } },
      order: { select: { order_no: true, client_name: true } },
    },
    orderBy: { created_at: "asc" },
  });
  const today = istDayStart(now);
  const late = open
    .map((r) => ({ ...r, ...r.order, days: daysWithCsm(r, now), promise: promiseState(r.expected_on, now) }))
    .filter((r) => r.promise !== "waiting");
  // A broken promise is chased at once. One Accounts already reminded about today is left alone.
  const forCsm = late.filter((r) => r.csm?.is_active && (r.promise === "missed" || r.days >= NUDGE_CSM_DAYS) && !(r.reminded_at && r.reminded_at >= today));
  const forAdmin = late.filter((r) => r.days >= TELL_ADMIN_DAYS);

  const byCsm = new Map<number, typeof late>();
  for (const r of forCsm) byCsm.set(r.csm_id!, [...(byCsm.get(r.csm_id!) ?? []), r]);
  const admins = forAdmin.length
    ? await prisma.user.findMany({ where: { ...withAnyRole(["ADMIN", "OPERATIONS_HEAD"]), is_active: true }, select: { id: true } })
    : [];

  // One note per person per day, however often this runs.
  const already = await prisma.notification.findMany({
    where: { title: { in: [CSM_TITLE, ADMIN_TITLE] }, created_at: { gte: today }, user_id: { in: [...byCsm.keys(), ...admins.map((a) => a.id)] } },
    select: { user_id: true, title: true },
  });
  const done = new Set(already.map((n) => `${n.title}:${n.user_id}`));

  const notes: { user_id: number; title: string; body: string; kind: string; link: string }[] = [];
  const nudged: number[] = [];
  for (const [userId, bills] of byCsm) {
    if (done.has(`${CSM_TITLE}:${userId}`)) continue;
    const n = bills.length;
    notes.push({
      user_id: userId, title: CSM_TITLE, kind: "warning", link: "bill-requests",
      body: `${n} ${n === 1 ? "bill is" : "bills are"} still to be sent: ${listBills(bills)}. Send them, or say when they will come.`,
    });
    nudged.push(...bills.map((b) => b.id));
  }
  if (forAdmin.length) {
    const byName = new Map<string, number>();
    for (const r of forAdmin) byName.set(r.csm?.name ?? "No CSM", (byName.get(r.csm?.name ?? "No CSM") ?? 0) + 1);
    const n = forAdmin.length;
    const body = `${n} ${n === 1 ? "bill has" : "bills have"} waited ${TELL_ADMIN_DAYS} working days or more. ${[...byName].map(([name, c]) => `${name}: ${c}`).join(", ")}. ${listBills(forAdmin)}.`;
    for (const a of admins) if (!done.has(`${ADMIN_TITLE}:${a.id}`)) notes.push({ user_id: a.id, title: ADMIN_TITLE, body, kind: "warning", link: "notifications" });
  }
  if (!notes.length) return 0;
  await prisma.$transaction([
    prisma.notification.createMany({ data: notes }),
    prisma.billRequest.updateMany({ where: { id: { in: nudged } }, data: { reminded_at: now, remind_count: { increment: 1 } } }),
  ]);
  return notes.length;
}

let timer: NodeJS.Timeout | null = null;

export function startBillReminders() {
  if (timer) return;
  const tick = () => {
    if (!reminderTimeReached(new Date())) return;
    sendBillNudges().catch((err) => console.error("Bill reminders failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 45_000).unref();
}
