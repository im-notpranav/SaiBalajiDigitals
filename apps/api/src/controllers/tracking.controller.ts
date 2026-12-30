import { CSM_STAFF } from "../utils/csm-requests";
import { Request, Response } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { FIELD_ROLES, withRole } from "../utils/roles";
import { csmJobsWhere } from "./work-jobs.controller";
import { getSetting } from "../utils/app-settings";
import { todayIst } from "../utils/report-range";
import { CODE_MS, hashSecret, KEEP_DAYS, newSecret, phoneSettings, statusOf, stopTime } from "../services/tracking";

/**
 * Location on duty (owner, 2026-12-24). Three callers:
 *  - the field person's web page asks for a one-time code after the attendance login;
 *  - the Android app swaps it for a token and sends points with that token only;
 *  - Cost Control, the Admin, the Operations Head and the Production Manager read the map. A CSM
 *    reads it for the people on their own jobs, and only for the days of those jobs.
 */

const oops = (res: Response, err: unknown, what: string) => {
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};

/** POST /api/attendance/track/code: a code for the app, good for two minutes and one use. */
export const trackCode = async (req: Request, res: Response) => {
  try {
    const open = await prisma.attendance.findFirst({ where: { user_id: req.user!.id, status: "OPEN" }, select: { id: true, in_at: true, kind: true } });
    if (!open) return res.status(409).json({ message: "Log in with your photo first." });
    const stop_at = stopTime(open.in_at, open.kind);
    if (stop_at <= new Date()) return res.status(409).json({ message: "Location is off for the day. It starts again with your next login." });
    const code = newSecret();
    const fresh = { code_hash: hashSecret(code), code_expires_at: new Date(Date.now() + CODE_MS) };
    // A phone already sending keeps its token until the new code is used.
    await prisma.trackSession.upsert({ where: { attendance_id: open.id }, create: { attendance_id: open.id, stop_at, ...fresh }, update: fresh });
    return res.status(201).json({ code });
  } catch (err) {
    return oops(res, err, "trackCode");
  }
};

/* ------------------------------------------------------------------ the phone */

const text = (max: number) => z.string().trim().max(max);
const pairBody = z.object({ code: text(100).min(20), device: text(200).optional() });

/** What every reply to the phone carries: how long to go on, and the settings to use. */
const orders = async (stop_at: Date) => ({ active: true, stop_in_s: Math.max(0, Math.round((stop_at.getTime() - Date.now()) / 1000)), settings: phoneSettings(await getSetting("track_minutes")) });
/** The phone stops at once and forgets its token. Sent with 403, not 401: Java's HTTP client loses the body of a 401. */
const STOP = { active: false };

/** POST /api/track/pair */
export const pairPhone = async (req: Request, res: Response) => {
  try {
    const b = pairBody.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Open the app again from your Attendance page." });
    const now = new Date();
    const code_hash = hashSecret(b.data.code);
    const token = newSecret();
    // The code is spent in the same statement that checks it, so two phones cannot both use it.
    const { count } = await prisma.trackSession.updateMany({
      where: { code_hash, code_expires_at: { gt: now }, stop_at: { gt: now }, attendance: { status: "OPEN", user: { is_active: true } } },
      data: { code_hash: null, code_expires_at: null, token_hash: hashSecret(token), paired_at: now, last_seen_at: now, state: "MOVING", location_ok: true, device: b.data.device ?? null },
    });
    if (!count) return res.status(410).json({ message: "This link has expired. Tap Start again on your Attendance page." });
    const s = await prisma.trackSession.findUniqueOrThrow({
      where: { token_hash: hashSecret(token) },
      select: { id: true, stop_at: true, attendance: { select: { user: { select: { name: true } } } } },
    });
    return res.status(201).json({ token, session: s.id, name: s.attendance.user.name, ...(await orders(s.stop_at)) });
  } catch (err) {
    return oops(res, err, "pairPhone");
  }
};

const pointsBody = z.object({
  /** The phone's clock now, to correct a wrong one. */
  now: z.number().int(),
  state: z.enum(["MOVING", "STILL"]),
  battery: z.number().int().min(0).max(100).nullish(),
  charging: z.boolean().nullish(),
  location_ok: z.boolean().nullish(),
  power_saver: z.boolean().nullish(),
  points: z
    .array(
      z.object({
        t: z.number().int(),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        acc: z.number().min(0).max(100_000).nullish(),
        stop: z.boolean().optional(),
        mock: z.boolean().optional(),
      }),
    )
    .max(500),
});

/** POST /api/track/points: a batch of points, or none for a "still alive" message. */
export const savePoints = async (req: Request, res: Response) => {
  try {
    const token = /^Bearer (\S{20,100})$/.exec(req.get("authorization") ?? "")?.[1];
    if (!token) return res.status(403).json(STOP);
    const s = await prisma.trackSession.findUnique({
      where: { token_hash: hashSecret(token) },
      include: { attendance: { select: { status: true, in_at: true, out_at: true, user: { select: { is_active: true } } } } },
    });
    // Another phone took over, or the entry is gone.
    if (!s) return res.status(403).json(STOP);
    const b = pointsBody.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Bad points." });

    const now = new Date();
    // A phone clock more than a minute out is corrected by the difference.
    const drift = Math.abs(now.getTime() - b.data.now) > 60_000 ? now.getTime() - b.data.now : 0;
    // On duty only: nothing before the login, after the logout, or past the cutoff is kept.
    const from = s.attendance.in_at.getTime() - 60_000;
    const until = Math.min(now.getTime() + 60_000, s.stop_at.getTime(), s.attendance.out_at?.getTime() ?? Infinity);
    const points = b.data.points
      .map((p) => ({ session_id: s.id, at: new Date(p.t + drift), lat: p.lat, lng: p.lng, accuracy_m: p.acc ?? null, stop: !!p.stop, mocked: !!p.mock }))
      .filter((p) => p.at.getTime() >= from && p.at.getTime() <= until);
    if (points.length) await prisma.trackPoint.createMany({ data: points, skipDuplicates: true });

    const newest = points.reduce<(typeof points)[number] | null>((a, p) => (!a || p.at > a.at ? p : a), null);
    const active = s.attendance.status === "OPEN" && s.attendance.user.is_active && now < s.stop_at;
    await prisma.trackSession.update({
      where: { id: s.id },
      data: {
        last_seen_at: now,
        state: b.data.state,
        battery_pct: b.data.battery ?? null,
        charging: b.data.charging ?? null,
        location_ok: b.data.location_ok ?? null,
        power_saver: b.data.power_saver ?? null,
        // Points can arrive late and out of order; only a newer one moves the pin.
        ...(newest && (!s.last_at || newest.at > s.last_at) && { last_at: newest.at, last_lat: newest.lat, last_lng: newest.lng, last_accuracy_m: newest.accuracy_m }),
      },
    });
    return res.json(active ? await orders(s.stop_at) : STOP);
  } catch (err) {
    return oops(res, err, "savePoints");
  }
};

/* ------------------------------------------------------------------ the office */

const trackSelect = {
  paired_at: true, stop_at: true, last_seen_at: true, state: true, battery_pct: true, charging: true, location_ok: true,
  power_saver: true, device: true, last_at: true, last_lat: true, last_lng: true, last_accuracy_m: true,
} as const;

/** People on a CSM's own jobs. A job cancelled or on hold gives no reason to see where they are. */
const onCsmJobs = (csmId: number): Prisma.WorkJobMemberWhereInput => ({ job: { AND: [csmJobsWhere(csmId), { status: { notIn: ["CANCELLED", "HOLD"] } }] } });

/** GET /api/tracking/live: everyone logged in now, with the last place and whether the phone is heard. */
export const liveTeam = async (req: Request, res: Response) => {
  try {
    const now = new Date();
    let mine: { user_id: number; start_date: Date; end_date: Date }[] | null = null;
    if (req.user!.role === "CSM") {
      // An open login is from today, or from yesterday when the work ran past midnight.
      const today = Date.parse(`${todayIst(now)}T00:00:00Z`);
      mine = await prisma.workJobMember.findMany({
        where: { ...onCsmJobs(req.user!.id), start_date: { lte: new Date(today) }, end_date: { gte: new Date(today - 2 * 86_400_000) } },
        select: { user_id: true, start_date: true, end_date: true },
      });
    }
    const minutes = await getSetting("track_minutes");
    const open = await prisma.attendance.findMany({
      // Cost Control sees overtime only once it is approved, and that is after the logout.
      where: { status: "OPEN", user: { NOT: CSM_STAFF }, ...(req.user!.role === "COST_CONTROL_MANAGER" && { kind: "DUTY" as const }), ...(mine && { user_id: { in: mine.map((m) => m.user_id) } }) },
      select: { id: true, kind: true, day: true, in_at: true, in_lat: true, in_lng: true, user: { select: { id: true, name: true, role: true, phone: true } }, track: { select: trackSelect } },
      orderBy: { user: { name: "asc" } },
    });
    const rows = mine ? open.filter((r) => mine.some((m) => m.user_id === r.user.id && m.start_date <= r.day && r.day <= m.end_date)) : open;
    return res.json({
      now,
      today: todayIst(now),
      people: rows.map(({ track, day, ...r }) => ({
        ...r,
        day: day.toISOString().slice(0, 10),
        status: statusOf(track, now, minutes),
        track: track?.paired_at ? track : null,
      })),
    });
  } catch (err) {
    return oops(res, err, "liveTeam");
  }
};

/** GET /api/tracking/people: the names for "See anyone's day". */
export const trackPeople = async (req: Request, res: Response) => {
  try {
    const people = await prisma.user.findMany({
      where:
        req.user!.role === "CSM"
          ? { workJobSlots: { some: { ...onCsmJobs(req.user!.id), end_date: { gte: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } } }
          : { OR: FIELD_ROLES.map((r) => withRole(r)), is_active: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    return res.json({ people });
  } catch (err) {
    return oops(res, err, "trackPeople");
  }
};

const routeQuery = z.object({ user_id: z.coerce.number().int().positive(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d))) });

/** GET /api/tracking/route?user_id=&day=: one person's day, every login of it, oldest point first. */
export const dayRoute = async (req: Request, res: Response) => {
  try {
    const q = routeQuery.safeParse(req.query);
    if (!q.success) return res.status(400).json({ message: "Pick a person and a day." });
    const day = new Date(`${q.data.day}T00:00:00Z`);
    if (req.user!.role === "CSM") {
      const theirs = await prisma.workJobMember.findFirst({
        where: { ...onCsmJobs(req.user!.id), user_id: q.data.user_id, start_date: { lte: day }, end_date: { gte: day } },
        select: { id: true },
      });
      if (!theirs) return res.status(403).json({ message: "This person was not on your jobs that day." });
    }
    const rows = await prisma.attendance.findMany({
      where: {
        user_id: q.data.user_id,
        day,
        ...(req.user!.role === "COST_CONTROL_MANAGER" && { OR: [{ kind: "DUTY" as const }, { overtime: { status: "APPROVED" as const } }] }),
      },
      select: {
        id: true, kind: true, status: true, in_at: true, in_lat: true, in_lng: true, in_address: true, out_at: true, out_lat: true, out_lng: true, out_address: true,
        track: { select: { ...trackSelect, points: { select: { at: true, lat: true, lng: true, accuracy_m: true, stop: true, mocked: true }, orderBy: { at: "asc" } } } },
      },
      orderBy: { in_at: "asc" },
    });
    return res.json({ day: q.data.day, shifts: rows.map(({ track, ...r }) => ({ ...r, device: track?.device ?? null, points: track?.points ?? [] })) });
  } catch (err) {
    return oops(res, err, "dayRoute");
  }
};
