/**
 * The admin's daily rate card summary (owner, 2026-12-20): once a client's card is approved, a
 * CSM's rate changes go live at once, so the admin is told once a day instead of once per rate.
 * Each admin gets one notification listing the changes since their last summary; the Rate Cards
 * page's "Changes" view has an Undo on each.
 */
import { prisma } from "../utils/prisma";
import { liveChanges } from "../utils/rate-card-approval";

export const DIGEST_TITLE = "Rate card changes";
const IST_MS = 330 * 60 * 1000;
/** Sent once the day's 19:00 has passed, India time. */
const SEND_FROM_IST_MINUTE = 19 * 60;
const SHOWN = 12;

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const istDayStart = (now: Date) => {
  const ist = new Date(now.getTime() + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS);
};

/** Sends today's summary to each admin who has not had one today. Returns how many were sent. */
export async function sendRateCardDigests(now = new Date()): Promise<number> {
  const admins = await prisma.user.findMany({
    where: {
      is_active: true,
      deleted_at: null,
      OR: [{ role: "ADMIN" }, { extra_roles: { has: "ADMIN" } }],
    },
    select: { id: true },
  });
  if (!admins.length) return 0;
  const last = await prisma.notification.findMany({
    where: { title: { startsWith: DIGEST_TITLE }, user_id: { in: admins.map((a) => a.id) } },
    orderBy: { created_at: "desc" },
    distinct: ["user_id"],
    select: { user_id: true, created_at: true },
  });
  const lastOf = new Map(last.map((l) => [l.user_id, l.created_at]));
  const today = istDayStart(now);
  const notes: { user_id: number; title: string; body: string; kind: string; link: string }[] = [];
  for (const a of admins) {
    const prev = lastOf.get(a.id);
    if (prev && prev >= today) continue; // one a day
    const since = prev ?? new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const changes = (await liveChanges(since)).filter((c) => !c.undone);
    if (!changes.length) continue;
    const listed = changes
      .slice(0, SHOWN)
      .map(
        (c) =>
          `${c.client.name} ${c.media} ${c.was != null ? `${money(c.was)} → ` : "new "}${money(c.rate)} (${c.by ?? "CSM"})`,
      )
      .join("; ");
    const more = changes.length > SHOWN ? `; and ${changes.length - SHOWN} more` : "";
    notes.push({
      user_id: a.id,
      title: `${DIGEST_TITLE}: ${changes.length}`,
      body: `CSMs changed ${changes.length} rate${changes.length === 1 ? "" : "s"}, live already: ${listed}${more}. Undo any on the Rate Cards page.`,
      kind: "info",
      link: "rates/changes",
    });
  }
  if (notes.length) await prisma.notification.createMany({ data: notes });
  return notes.length;
}

let timer: NodeJS.Timeout | null = null;

/** Checks every 15 minutes; sends once the day's 19:00 has passed (India time). */
export function startRateCardDigest() {
  if (timer) return;
  const tick = () => {
    const ist = new Date(Date.now() + IST_MS);
    if (ist.getUTCHours() * 60 + ist.getUTCMinutes() < SEND_FROM_IST_MINUTE) return;
    sendRateCardDigests().catch((err) =>
      console.error("Rate card summary failed:", err?.message ?? err),
    );
  };
  timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  setTimeout(tick, 45_000).unref();
}
