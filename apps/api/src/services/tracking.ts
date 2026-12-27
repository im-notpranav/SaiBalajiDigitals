import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../utils/prisma";
import { istDay } from "../utils/report-range";
import { OT_CLOSE_HOURS } from "./overtime";

/**
 * Location of pasters, helpers and drivers while they are logged in (owner, 2026-12-24).
 *
 * Costs are kept at nothing: the phone's own GPS, this server's database and free map pictures.
 * No point is ever sent to a paid address lookup.
 */

/**
 * What the phone does, sent to it when it pairs and with every reply, so battery and detail can be
 * tuned here without a new APK. Longer times use less battery.
 */
export const PHONE_SETTINGS = {
  /** Seconds between GPS points while moving. */
  move_every_s: 60,
  /** The phone may hold points this long and hand them over together, so it sleeps in between. */
  batch_s: 180,
  /** Seconds between uploads while moving. */
  upload_every_s: 300,
  /** Within `still_radius_m` for this long counts as standing still: the GPS goes off. */
  still_after_s: 240,
  still_radius_m: 60,
  /** After a movement alarm, a rough low-power check must show this much travel to start the GPS. */
  leave_m: 100,
  /** Seconds between "still alive" messages while standing still. */
  heartbeat_s: 1800,
};

/**
 * The settings with the Admin's minutes between points (1 to 60). The other times grow with it: the
 * app takes a gap longer than its batch time allows as the person having stopped, and there is
 * nothing to upload before the next point.
 */
export const phoneSettings = (minutes: number) => ({
  ...PHONE_SETTINGS,
  move_every_s: minutes * 60,
  batch_s: Math.min(1800, Math.max(PHONE_SETTINGS.batch_s, minutes * 60)),
  upload_every_s: Math.max(PHONE_SETTINGS.upload_every_s, minutes * 60),
});

/** Tracking stops by itself at this India-time hour when nobody logs out. */
export const CUTOFF_HOUR = 22;
/** A login after the cutoff, or shortly before it (night work), is followed for this long instead. */
const LATE_SHIFT_HOURS = 8;
/** Never longer than this, so a login after midnight does not run until the next night. */
const MAX_HOURS = 16;
export const KEEP_DAYS = 90;
export const CODE_MS = 2 * 60_000;

const HOUR = 3_600_000;

export function stopTime(inAt: Date, kind: "DUTY" | "OVERTIME" = "DUTY"): Date {
  // Overtime closes by itself after this long, so its tracking does too.
  if (kind === "OVERTIME") return new Date(inAt.getTime() + OT_CLOSE_HOURS * HOUR);
  const cutoff = Date.parse(`${istDay(inAt)}T00:00:00Z`) - 5.5 * HOUR + CUTOFF_HOUR * HOUR;
  const left = cutoff - inAt.getTime();
  return new Date(left >= 2 * HOUR ? Math.min(cutoff, inAt.getTime() + MAX_HOURS * HOUR) : inAt.getTime() + LATE_SHIFT_HOURS * HOUR);
}

export const newSecret = () => randomBytes(32).toString("base64url");
export const hashSecret = (s: string) => createHash("sha256").update(s).digest("hex");

/** The phone is expected every heartbeat; Android may delay one, so two late ones count as lost. */
const LOST_MS = (PHONE_SETTINGS.heartbeat_s * 2 + 300) * 1000;
/** While moving it uploads every few minutes, so silence shows sooner. */
const LOST_MOVING_MS = 20 * 60_000;

export type TrackStatus = "NOT_STARTED" | "MOVING" | "STILL" | "LOCATION_OFF" | "NO_SIGNAL" | "ENDED";

export function statusOf(
  t: { paired_at: Date | null; stop_at: Date; last_seen_at: Date | null; state: string | null; location_ok: boolean | null } | null,
  now = new Date(),
  minutes = 1,
): TrackStatus {
  if (!t?.paired_at) return "NOT_STARTED";
  if (now >= t.stop_at) return "ENDED";
  const silent = now.getTime() - (t.last_seen_at ?? t.paired_at).getTime();
  if (silent > (t.state === "MOVING" ? Math.max(LOST_MOVING_MS, (2 * minutes + 10) * 60_000) : LOST_MS)) return "NO_SIGNAL";
  if (t.location_ok === false) return "LOCATION_OFF";
  return t.state === "MOVING" ? "MOVING" : "STILL";
}

/** Deletes points, and the last place on old sessions, after 90 days. */
export async function deleteOldPoints(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - KEEP_DAYS * 24 * HOUR);
  const { count } = await prisma.trackPoint.deleteMany({ where: { at: { lt: before } } });
  await prisma.trackSession.updateMany({
    where: { last_at: { lt: before } },
    data: { last_at: null, last_lat: null, last_lng: null, last_accuracy_m: null },
  });
  return count;
}

let timer: NodeJS.Timeout | null = null;

/** Clears old points once a day. */
export function startTrackingCleanup() {
  if (timer) return;
  const tick = () => void deleteOldPoints().catch((err) => console.error("[tracking] cleanup:", err));
  timer = setInterval(tick, 24 * HOUR);
  timer.unref();
  setTimeout(tick, 2 * 60_000).unref();
}
