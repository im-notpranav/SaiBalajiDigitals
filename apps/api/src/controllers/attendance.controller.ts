import { csmBranch } from "../utils/branches";
import { CSM_STAFF, csmDailyLogin, isCsmStaff } from "../utils/csm-requests";
import { isAway } from "../utils/distance";
import { csmDays, csmTotals } from "../services/csm-days";
import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { objectStore } from "../utils/object-store";
import { detectFileType } from "../utils/payment-files";
import { ATTENDANCE_GROUPS, isAttendanceGroup } from "../utils/attendance-groups";
import { askedMonth } from "../utils/attendance-month";
import { todayIst } from "../utils/report-range";
import { getSetting } from "../utils/app-settings";
import { holdsRole } from "../utils/roles";
import { findAddress } from "../services/recce/geocode";
import { statusOf } from "../services/tracking";
import { closeMissedLogouts, tellMissedOvertime } from "../services/attendance";
import { addOvertimeEntry, closeMissedOvertime, dayOffName, overtimeStart } from "../services/overtime";
import { notifyRole, sentence } from "../services/notifications.service";
import { dayKey, formatMinutes } from "../utils/work-allocation";
import { dutyDay, FULL_DAY_MINUTES, fullDayAt } from "../services/duty-hours";
import { isFutureMonth, monthReport, monthWorkbook, peopleOf } from "../services/attendance-report";
import { plainNumber } from "../services/bio-people";
import { daysToFix, unknownNumbers } from "../services/attendance-fixes";
import { blankDays } from "../services/payroll-month";
import { staffDays, type StaffDay, type StaffMonth } from "../services/staff-days";
import { dailyReport, dailyWorkbook, dayBlocksWorkbook, dayReportWorkbook, ofGroup } from "../services/attendance-daily";
import { contentDisposition } from "../utils/payment-files";
import { dayQuery } from "../utils/validators";

/**
 * Login and logout of pasters, helpers and drivers (owner, 2026-12-22). Each is a photo with the
 * phone's location; the time is the server's, so a wrong phone clock changes nothing. Cost Control,
 * the Production Manager or the Admin looks at them. A missing logout is a half day until the Admin
 * approves the right time (owner, 2027-01-01). What the hours count is in services/duty-hours.ts. Overtime is a login of its own kind, by the rules in services/overtime.ts.
 */

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, what: string) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "Invalid id.");
  return id;
};
const isOffice = (u: { role: string; extra_roles?: readonly string[] | null }) =>
  (["COST_CONTROL_MANAGER", "OPERATION_MANAGER", "ADMIN", "OPERATIONS_HEAD"] as const).some((r) => holdsRole(u, r));

/** A field person logs in for themselves, so an office role held as well does not matter here. */
export const FIELD_STAFF = ["PASTER", "HELPER", "DRIVER"] as const;

/** CSMs' attendance is for the Admin and Cost Control only (owner, 2026-12-30). */
const csms = (req: Request) => req.user!.role === "ADMIN" || req.user!.role === "COST_CONTROL_MANAGER";
/** Whose month is asked for: ?user_id= for a CRM account, ?number= for someone without one, or everyone's. */
const whoOf = (req: Request) =>
  req.query.user_id ? `u${idOf(req.query.user_id)}` : typeof req.query.number === "string" && req.query.number ? plainNumber(req.query.number) : null;

const include = {
  user: { select: { id: true, name: true, role: true } },
  reviewer: { select: { id: true, name: true } },
  photos: { select: { kind: true } },
  overtime: { select: { id: true, status: true, minutes: true, missed_logout: true, reject_reason: true } },
} satisfies Prisma.AttendanceInclude;
type Row = Prisma.AttendanceGetPayload<{ include: typeof include }>;

const out = ({ photos, day, ...r }: Row) => ({
  ...r,
  day: day.toISOString().slice(0, 10),
  in_photo: photos.some((p) => p.kind === "IN"),
  out_photo: photos.some((p) => p.kind === "OUT"),
});

/** Each person's day by "user day", to look one up for a login. */
const byUserDay = (people: StaffMonth[]) => new Map(people.flatMap((p) => p.days.map((d): [string, StaffDay] => [`${p.user_id} ${d.day}`, d])));

/**
 * Field staff's entries with what each counts of the day's duty (`counted`, at most 10 hours a day)
 * and whether that day is a half day, so every screen agrees with the reports. The day itself also
 * has the punches on the office machine, so it has the last word.
 */
const outCounted = (rows: Row[], known: Map<string, StaffDay>) => {
  const byDay = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.kind !== "DUTY") continue;
    const key = `${r.user_id} ${dayKey(r.day)}`;
    byDay.set(key, [...(byDay.get(key) ?? []), r]);
  }
  const counts = new Map<number, { counted: number; half_day: boolean }>();
  for (const [key, logins] of byDay) {
    logins.sort((a, b) => a.in_at.getTime() - b.in_at.getTime());
    const { counted, days } = dutyDay(dayKey(logins[0].day), logins);
    const half_day = (known.get(key)?.days ?? days) === 0.5;
    logins.forEach((l, i) => counts.set(l.id, { counted: counted[i], half_day }));
  }
  return rows.map((r) => ({ ...out(r), ...counts.get(r.id) }));
};

/** The place, sent in a header so it stays out of web addresses and their logs. */
const placeSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100_000).nullish(),
});
const placeOf = (req: Request) => {
  try {
    return placeSchema.parse(JSON.parse(String(req.headers["x-place"] ?? "")));
  } catch {
    throw new HttpError(400, "Your location is needed. Allow location and try again.");
  }
};

/** The approved visit this login is for, or none for a normal day (owner, 2026-12-30). */
const visitOf = (req: Request) => {
  const id = Number(req.headers["x-visit"]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
async function visitProblem(db: Prisma.TransactionClient | typeof prisma, id: number, userId: number, today: string): Promise<string | null> {
  const v = await db.csmDayRequest.findFirst({ where: { id, user_id: userId, kind: "VISIT" }, include: { attendance: { select: { id: true } } } });
  if (!v || v.status !== "APPROVED") return "This visit is not approved.";
  if (v.day.toISOString().slice(0, 10) !== today) return "This visit is for another day.";
  return v.attendance ? "You already logged in for this visit." : null;
}
/** The office a CSM logs in from. */
const officeOf = async (userId: number) => prisma.branch.findUnique({ where: { id: await csmBranch(prisma, userId) }, select: { office_lat: true, office_lng: true, office_radius_m: true } });

/** What is done on overtime, sent URL-encoded in a header because the body is the photo. */
const detailsOf = (req: Request) => {
  let text = "";
  try {
    text = decodeURIComponent(String(req.headers["x-work-details"] ?? "")).trim();
  } catch {
    // Not readable: refused below.
  }
  if (text.length < 3) throw new HttpError(400, "Write the work details first.");
  return text.slice(0, 500);
};

const alreadyIn = (open: { kind: string }) =>
  new HttpError(409, open.kind === "OVERTIME" ? "You are on overtime. Log out of it first." : "You are already logged in. Log out first.");

/** POST /api/attendance/in and /out, and the same under /overtime: the photo is the request body. */
const stamp = (kind: "IN" | "OUT", work: "DUTY" | "OVERTIME") => async (req: Request, res: Response) => {
  let key: string | null = null;
  try {
    const user = req.user!;
    const place = placeOf(req);
    const details = work === "OVERTIME" ? detailsOf(req) : null;
    const data = Buffer.isBuffer(req.body) && req.body.length ? req.body : null;
    if (!data) throw new HttpError(400, "Take a photo first.");
    const mime = detectFileType(data);
    if (!mime || mime === "application/pdf" || mime === "image/heic") throw new HttpError(415, "Take the photo again: only JPG, PNG and WEBP photos can be used.");
    await closeMissedLogouts();
    const now = new Date();
    // A CSM logs in from anywhere, on any day; away from the office with no visit, the Admin sees it.
    // For now only for an approved visit. Logging out always works, for a login already open.
    const csm = user.role === "CSM";
    const visit = csm && kind === "IN" ? visitOf(req) : null;
    if (csm && kind === "IN" && !visit && !csmDailyLogin()) throw new HttpError(409, "Login is only for an approved site or client visit.");
    const away = csm && !visit ? !!isAway(place, await officeOf(user.id)) : false;

    // Turned away before the photo is stored; checked again under the lock below.
    const waiting = await prisma.attendance.findFirst({ where: { user_id: user.id, status: "OPEN" }, select: { kind: true } });
    const notIn = work === "OVERTIME" ? "You are not on overtime. A forgotten overtime closes by itself after 12 hours." : "You are not logged in.";
    if (kind === "OUT" && waiting?.kind !== work) throw new HttpError(409, notIn);
    if (kind === "IN" && work === "OVERTIME") {
      const start = await overtimeStart(prisma, user.id, now);
      if (!start.ok) throw new HttpError(409, start.why);
    } else if (kind === "IN") {
      if (waiting) throw alreadyIn(waiting);
      const notNow = visit && (await visitProblem(prisma, visit, user.id, todayIst(now)));
      if (notNow) throw new HttpError(409, notNow);
      const off = csm ? null : await dayOffName(prisma, todayIst(now));
      if (off) throw new HttpError(409, `Today is a day off (${off}). Start overtime instead.`);
    }

    const address = await findAddress(place.lat, place.lng)
      .then((a) => a?.address ?? null)
      .catch(() => null); // Not set up, or Google failed: the map point is still kept.
    if (objectStore) {
      const k = `attendance/${user.id}/${randomUUID()}`;
      await objectStore.put(k, data, mime);
      key = k;
    }
    let closedFirst: { day: Date } | null = null;
    const row = await prisma.$transaction(async (tx) => {
      // One at a time per person, so a double tap cannot log in twice.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7226, ${user.id}::int)`;
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(user.id)}, true)`;
      const open = await tx.attendance.findFirst({ where: { user_id: user.id, status: "OPEN" } });
      const photo = { kind, mime, size_bytes: data.length, ...(key ? { storage: "r2", storage_key: key } : { storage: "db", data }) };
      if (kind === "IN") {
        let day_off = false;
        if (work === "OVERTIME") {
          const start = await overtimeStart(tx, user.id, now);
          if (!start.ok) throw new HttpError(409, start.why);
          if (start.close_first && (await closeMissedOvertime(tx, start.close_first))) closedFirst = start.close_first;
          day_off = !!start.day_off;
        } else if (open) throw alreadyIn(open);
        const notNow = visit && (await visitProblem(tx, visit, user.id, todayIst(now)));
        if (notNow) throw new HttpError(409, notNow);
        return tx.attendance.create({
          data: {
            user_id: user.id,
            kind: work,
            day_off,
            in_details: details,
            day: new Date(`${todayIst(now)}T00:00:00Z`),
            in_at: now,
            in_lat: place.lat,
            in_lng: place.lng,
            in_accuracy_m: place.accuracy ?? null,
            in_address: address,
            visit_id: visit,
            away,
            photos: { create: photo },
          },
          include,
        });
      }
      if (!open || open.kind !== work) throw new HttpError(409, notIn);
      const done = await tx.attendance.update({
        where: { id: open.id },
        data: {
          status: "DONE",
          out_at: now,
          out_lat: place.lat,
          out_lng: place.lng,
          out_accuracy_m: place.accuracy ?? null,
          out_address: address,
          out_details: details,
          ...(away && !open.visit_id ? { away: true } : {}),
          minutes: Math.max(0, Math.round((now.getTime() - open.in_at.getTime()) / 60_000)),
          photos: { create: photo },
        },
        include,
      });
      if (work === "DUTY") return done;
      await addOvertimeEntry(tx, done, false);
      return tx.attendance.findUniqueOrThrow({ where: { id: done.id }, include });
    });
    if (work === "OVERTIME") {
      if (closedFirst) await tellMissedOvertime(user.id, user.name, (closedFirst as { day: Date }).day);
      await (kind === "IN"
        ? notifyRole("OPERATION_MANAGER", `${user.name} started overtime`, `${sentence(details!)} You approve it after they log out.`, "info", null, "overtime")
        : notifyRole("OPERATION_MANAGER", "Overtime waiting for approval", `${user.name} did ${formatMinutes(row.overtime!.minutes)} of overtime: ${sentence(details!)}`, "info", null, `overtime/${row.overtime!.id}`)
      ).catch((err) => console.error("[attendance] notify:", err));
    }
    return res.status(201).json({ entry: out(row) });
  } catch (err) {
    if (key && objectStore) await objectStore.remove(key).catch(() => {});
    return fail(res, err, `attendance ${kind}`);
  }
};
export const logIn = stamp("IN", "DUTY");
export const logOut = stamp("OUT", "DUTY");
export const overtimeIn = stamp("IN", "OVERTIME");
export const overtimeOut = stamp("OUT", "OVERTIME");

/** GET /api/attendance/mine?month=YYYY-MM: the person's own month, and the login still open. */
export const myAttendance = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const { month, from, to } = askedMonth(req.query.month);
    const now = new Date();
    if (req.user!.role === "CSM") {
      const today = new Date(`${todayIst(now)}T00:00:00Z`);
      const [open, [mine], visits] = await Promise.all([
        prisma.attendance.findFirst({ where: { user_id: req.user!.id, status: "OPEN" }, include }),
        csmDays(from, to, req.user!.id),
        prisma.csmDayRequest.findMany({ where: { user_id: req.user!.id, kind: "VISIT", status: "APPROVED", day: today, attendance: null }, select: { id: true, client_name: true, area: true, reason: true }, orderBy: { id: "asc" } }),
      ]);
      return res.json({ month, today: todayIst(), open: open && out(open), days: mine?.days ?? [], totals: mine && csmTotals(mine), visits, daily_login: csmDailyLogin() });
    }
    const [open, rows, track, start, [me]] = await Promise.all([
      prisma.attendance.findFirst({ where: { user_id: req.user!.id, status: "OPEN" }, include }),
      prisma.attendance.findMany({ where: { user_id: req.user!.id, day: { gte: from, lt: to } }, include, orderBy: { in_at: "asc" } }),
      prisma.trackSession.findFirst({ where: { attendance: { user_id: req.user!.id, status: "OPEN" } } }),
      overtimeStart(prisma, req.user!.id, now),
      staffDays(from, to, { userIds: [req.user!.id], openToday: true, csms: true }),
    ]);
    // The open login may be from yesterday, or outside the month asked for.
    const openDay = open?.kind === "DUTY" ? await prisma.attendance.findMany({ where: { user_id: req.user!.id, kind: "DUTY", day: open.day }, select: { status: true, minutes: true, in_at: true }, orderBy: { in_at: "asc" } }) : [];
    // A punch on the office machine before the login began the day earlier.
    const now_open = me?.days.find((d) => open && d.day === dayKey(open.day));
    const punched = now_open?.source === "BOTH" && open?.kind === "DUTY" ? new Date(new Date(now_open.in_at!).getTime() + FULL_DAY_MINUTES * 60_000) : null;
    // `tracking` tells the person's page whether their phone is sending its location (2026-12-24).
    return res.json({ month, today: todayIst(), open: open && out(open), entries: outCounted(rows, byUserDay(me ? [me] : [])),
      /** When the duty now open becomes a full day; a logout before it is a half day (2026-12-31). */
      full_day_at: punched ?? (open && fullDayAt(dayKey(open.day), openDay)),
      /** Present, absent, on leave or off, for the colours of the calendar (2026-12-28). */
      days: me?.days ?? [],
      tracking: open && statusOf(track, now, await getSetting("track_minutes")),
      /** Sunday or a holiday's name: overtime only. */
      day_off: start.day_off,
      overtime: start.ok ? { can_start: true, why: null } : { can_start: false, why: start.why },
    });
  } catch (err) {
    return fail(res, err, "myAttendance");
  }
};

/** GET /api/attendance?month=YYYY-MM: everyone's month, for Cost Control, the Admin and the Operations Head. */
export const listAttendance = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const { month, from, to } = askedMonth(req.query.month);
    const [rows, days] = await Promise.all([
      // Overtime is on its own page: Cost Control may see it only once approved.
      prisma.attendance.findMany({ where: { kind: "DUTY", day: { gte: from, lt: to }, user: { NOT: CSM_STAFF } }, include, orderBy: { in_at: "desc" } }),
      staffDays(from, to, { openToday: true, csms: false }),
    ]);
    const people = days.map(({ key, user_id, name, role }) => ({ key, user_id, name, role })).sort((a, b) => a.name.localeCompare(b.name));
    const known = byUserDay(days);
    return res.json({ month, today: todayIst(), entries: outCounted(rows, known), people });
  } catch (err) {
    return fail(res, err, "listAttendance");
  }
};

/** GET /api/attendance/report?month=&user_id=: one row per person per date, and totals per person. */
export const attendanceReport = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const { month, from, to } = askedMonth(req.query.month);
    return res.json({ month, today: todayIst(), ...(await monthReport(from, to, whoOf(req), csms(req))) });
  } catch (err) {
    return fail(res, err, "attendanceReport");
  }
};

/**
 * GET /api/attendance/to-fix: days without a time out or a time in, numbers on the machine that are nobody's, and
 * for those who see everyone, the working days that say nothing and hold back payroll (owner, 2027-01-01).
 */
export const attendanceToFix = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const [days, unknown, blanks] = await Promise.all([daysToFix(csms(req)), unknownNumbers(), csms(req) ? blankDays() : []]);
    return res.json({ today: todayIst(), days, unknown, blanks });
  } catch (err) {
    return fail(res, err, "attendanceToFix");
  }
};

/** GET /api/attendance/days?month=&user_id= or &number=: one person's every date, for their calendar in the office. */
export const personDays = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const { month, from, to } = askedMonth(req.query.month);
    const who = whoOf(req);
    if (!who) throw new HttpError(400, "Pick a person.");
    const [person] = await peopleOf(from, to, who, csms(req));
    return res.json({ month, days: person?.days ?? [] });
  } catch (err) {
    return fail(res, err, "personDays");
  }
};

export const sendExcel = (res: Response, name: string, file: Buffer) => {
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", contentDisposition(name, true));
  return res.status(200).end(file);
};

/** GET /api/attendance/report/excel?month=&user_id=: everyone's month, or one person's when user_id is given (2026-12-28). */
export const attendanceReportExcel = async (req: Request, res: Response) => {
  try {
    const { month } = askedMonth(req.query.month);
    if (isFutureMonth(month)) throw new HttpError(400, "That month has not come yet.");
    await closeMissedLogouts();
    const made = await monthWorkbook(month, whoOf(req), csms(req));
    if (!made) throw new HttpError(404, "Person not found.");
    return sendExcel(res, made.name, made.file);
  } catch (err) {
    return fail(res, err, "attendanceReportExcel");
  }
};

/** ?date=YYYY-MM-DD, today when it is not given. */
const pastDay = (raw: unknown) => {
  const today = todayIst();
  if (raw === undefined) return today;
  const d = dayQuery.safeParse(raw);
  if (!d.success) throw new HttpError(400, "Pick a date.");
  if (d.data > today) throw new HttpError(400, "That day has not come yet.");
  return d.data;
};

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * GET /api/attendance/daily?date=: everyone that day, with who is absent or on leave (2026-12-28);
 * whether the day's report is shared, and the WhatsApp group of whoever asks (2027-01-02).
 */
export const dailyAttendance = async (req: Request, res: Response) => {
  try {
    const day = pastDay(req.query.date);
    await closeMissedLogouts();
    const [report, shared, me] = await Promise.all([
      dailyReport(day, csms(req)),
      prisma.attendanceShare.findUnique({ where: { day: dateOf(day) }, select: { shared_at: true, sharer: { select: { name: true } } } }),
      prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { whatsapp_group_link: true, whatsapp_group_name: true } }),
    ]);
    return res.json({
      day,
      today: todayIst(),
      ...report,
      shared: shared && { at: shared.shared_at, by: shared.sharer?.name ?? null },
      whatsapp: { link: me.whatsapp_group_link, name: me.whatsapp_group_name },
    });
  } catch (err) {
    return fail(res, err, "dailyAttendance");
  }
};

/** POST /api/attendance/daily/shared { day }: the day's report went to WhatsApp, so the reminders stop. The first one is kept. */
export const shareDaily = async (req: Request, res: Response) => {
  try {
    const day = pastDay(req.body?.day);
    await prisma.attendanceShare.createMany({ data: [{ day: dateOf(day), shared_by: req.user!.id }], skipDuplicates: true });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "shareDaily");
  }
};

/** GET /api/attendance/daily/blocks/excel?date=&group=: present, absent, late, login and logout missing, of one group or everyone. */
export const dayBlocksExcel = async (req: Request, res: Response) => {
  try {
    const day = pastDay(req.query.date);
    const raw = req.query.group;
    if (raw !== undefined && !isAttendanceGroup(raw)) throw new HttpError(400, "Pick a group.");
    const group = raw ?? null;
    await closeMissedLogouts();
    const file = await dayBlocksWorkbook(day, ofGroup(await dailyReport(day, csms(req)), group), group);
    return sendExcel(res, `Attendance ${group ? `${ATTENDANCE_GROUPS[group]} ` : ""}${day.split("-").reverse().join("-")}.xlsx`, file);
  } catch (err) {
    return fail(res, err, "dayBlocksExcel");
  }
};

/** GET /api/attendance/daily/excel?date=: the Absent Detail sheet, and everyone on a second sheet. */
export const dailyAttendanceExcel = async (req: Request, res: Response) => {
  try {
    const day = pastDay(req.query.date);
    await closeMissedLogouts();
    return sendExcel(res, `Absent Detail ${day.split("-").reverse().join("-")}.xlsx`, await dailyWorkbook(day, await dailyReport(day, csms(req))));
  } catch (err) {
    return fail(res, err, "dailyAttendanceExcel");
  }
};

/** GET /api/attendance/daily/report/excel?date=: everyone that day, with overtime and the day's counts. */
export const dayReportExcel = async (req: Request, res: Response) => {
  try {
    const day = pastDay(req.query.date);
    await closeMissedLogouts();
    return sendExcel(res, `Attendance All Staff ${day.split("-").reverse().join("-")}.xlsx`, await dayReportWorkbook(day, await dailyReport(day, csms(req))));
  } catch (err) {
    return fail(res, err, "dayReportExcel");
  }
};

const reviewBody = z.object({
  /** Times are corrected by a request, which only the Admin approves (attendance-requests.controller.ts). */
  out_at: z.undefined({ invalid_type_error: "Open the day and correct its times there. The Admin approves it." }),
  note: z.string().trim().max(300).optional(),
});

/** POST /api/attendance/:id/review: the photos and places were looked at. */
export const reviewAttendance = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const b = reviewBody.safeParse(req.body);
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Check the details.");
    const { note } = b.data;
    const row = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(user.id)}, true)`;
      const e = await tx.attendance.findUnique({ where: { id }, include: { user: { select: { role: true, extra_roles: true } } } });
      if (!e || e.kind !== "DUTY") throw new HttpError(404, "Entry not found.");
      // A CSM's days are for the Admin and Cost Control only (owner, 2026-12-30).
      if (isCsmStaff(e.user) && user.role !== "ADMIN" && user.role !== "COST_CONTROL_MANAGER") throw new HttpError(403, "The Admin or Cost Control reviews a CSM's attendance.");
      if (e.user_id === user.id) throw new HttpError(403, "Someone else must review your own login.");
      if (e.status === "OPEN") throw new HttpError(409, "This person is still logged in.");
      return tx.attendance.update({
        where: { id },
        data: {
          reviewed_at: new Date(),
          reviewed_by: user.id,
          review_note: note || null,
        },
        include,
      });
    });
    return res.json({ entry: out(row) });
  } catch (err) {
    return fail(res, err, "reviewAttendance");
  }
};

/**
 * GET /api/attendance/:id/photo/:kind ("in" or "out"): the person's own, or any for the office. Cost
 * Control sees overtime only once it is approved, its photos included.
 */
export const attendancePhoto = async (req: Request, res: Response) => {
  try {
    const kind = String(req.params.kind).toUpperCase();
    const photo = await prisma.attendancePhoto.findFirst({
      where: {
        attendance_id: idOf(req.params.id),
        kind,
        attendance: !isOffice(req.user!)
          ? { user_id: req.user!.id }
          : req.user!.role === "COST_CONTROL_MANAGER"
            ? { OR: [{ kind: "DUTY" }, { overtime: { status: "APPROVED" } }] }
            : req.user!.role !== "ADMIN" ? { user: { NOT: CSM_STAFF } } : {},
      },
    });
    const data = photo?.data ? Buffer.from(photo.data) : photo?.storage_key ? await objectStore?.get(photo.storage_key) : null;
    if (!photo || !data) throw new HttpError(404, "Photo not found");
    res.setHeader("Content-Type", photo.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err, "attendancePhoto");
  }
};
