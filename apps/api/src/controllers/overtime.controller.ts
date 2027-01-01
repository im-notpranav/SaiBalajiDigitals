import { Request, Response } from "express";
import type { OvertimeStatus, Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { withEmpCode } from "../utils/emp-code";
import { overtimeDecisionSchema, overtimeEditSchema, dayQuery } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { fieldPerson } from "../utils/roles";
import { markReturned, recordReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { notifyUser, sentence } from "../services/notifications.service";
import { closeMissedLogouts } from "../services/attendance";
import { attendancePersonName, listedPeople } from "../services/attendance-people";
import { countedMinutes, entryTimes, OT_CLOSE_HOURS } from "../services/overtime";
import { refusePaidDays } from "../services/payroll-month";
import { PayError } from "../utils/pay-error";
import {
  addDays,
  dayKey,
  formatMinutes,
  isOvertimeOverlapViolation,
  lockRows,
  parseDay,
  todayIST,
} from "../utils/work-allocation";

/**
 * Overtime register. Each entry is made by a person's overtime logout (services/overtime.ts), or
 * from the punches once the day is over (services/overtime-punches.ts), and waits here for the
 * Production Manager, with the Admin as backup (owner, 2026-12-27 and 2027-01-01). Cost Control
 * reads approved entries only. Entries typed in by a manager before that stay as history.
 */

class HttpError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

function sendError(res: Response, err: any) {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.body });
  if (err instanceof PayError) return res.status(err.status).json({ message: err.message });
  if (isOvertimeOverlapViolation(err)) {
    return res.status(409).json({ message: "This person already has overtime logged for part of that time. Reload and try again." });
  }
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
}

const parseId = (raw: unknown) => {
  const id = parseInt(String(raw), 10);
  if (!Number.isInteger(id)) throw new HttpError(400, "Invalid id");
  return id;
};

async function withAudit<T>(userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
    return fn(tx);
  });
}

const otInclude = {
  user: { select: { id: true, name: true, role: true, extra_roles: true, username: true } },
  workJob: { select: { id: true, work_details: true, order: { select: { order_no: true } } } },
  csmCode: { select: { id: true, code: true } },
  creator: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
  editor: { select: { id: true, name: true } },
  attendance: {
    select: {
      id: true, status: true, day_off: true, in_at: true, in_lat: true, in_lng: true, in_address: true, in_details: true,
      out_at: true, out_lat: true, out_lng: true, out_address: true, out_details: true, out_corrected: true,
      photos: { select: { kind: true } },
      track: { select: { paired_at: true } },
    },
  },
} satisfies Prisma.OvertimeEntryInclude;

type OtRow = Prisma.OvertimeEntryGetPayload<{ include: typeof otInclude }>;

type Listed = Awaited<ReturnType<typeof listedPeople>>;

function serializeOvertime(o: OtRow, listed: Listed) {
  const { photos, track, ...login } = o.attendance ?? {};
  const p = listed.get(o.number ?? "");
  const person = o.user && fieldPerson(o.user);
  return {
    id: o.id,
    /** Someone without a CRM account has no id or role, only the job in the office's list. */
    user: person ? { ...withEmpCode(person), role: person.role ?? o.user!.role, job: null } : { id: null, name: p?.name ?? o.number!, role: null, emp_code: o.number, job: p?.designation ?? null },
    from_punches: o.from_punches,
    work_date: dayKey(o.work_date),
    start_time: o.start_time,
    end_time: o.end_time,
    minutes: o.minutes,
    hours: Math.round((o.minutes / 60) * 100) / 100,
    duration: formatMinutes(o.minutes),
    past_midnight: o.end_time <= o.start_time,
    work_job: o.workJob,
    csm_code: o.csmCode,
    remarks: o.remarks,
    /** The real login and logout, or null on an entry typed in by hand. */
    login: o.attendance && {
      ...login,
      in_photo: !!photos?.some((p) => p.kind === "IN"),
      out_photo: !!photos?.some((p) => p.kind === "OUT"),
      tracked: !!track?.paired_at,
    },
    missed_logout: o.missed_logout,
    editor: o.editor,
    edited_at: o.edited_at,
    edit_reason: o.edit_reason,
    status: o.status,
    creator: o.creator,
    decider: o.decider,
    decided_at: o.decided_at,
    reject_reason: o.reject_reason,
    created_at: o.created_at,
  };
}

const serializeAll = async (rows: OtRow[]) => {
  const listed = await listedPeople(rows);
  return rows.map((o) => serializeOvertime(o, listed));
};

const fmtDay = (d: string) => parseDay(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

// ---------------------------------------------------------------------------
// Managers
// ---------------------------------------------------------------------------

export const listOvertime = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const today = todayIST();
    const from = dayQuery.safeParse(req.query.from).success ? String(req.query.from) : addDays(today, -30);
    const to = dayQuery.safeParse(req.query.to).success ? String(req.query.to) : today;
    const where: Prisma.OvertimeEntryWhereInput = { work_date: { gte: parseDay(from), lte: parseDay(to) } };
    if (req.query.user_id) where.user_id = parseId(req.query.user_id);
    if (req.query.status) where.status = { in: String(req.query.status).split(",").filter(Boolean) as OvertimeStatus[] };
    if (req.user!.role === "COST_CONTROL_MANAGER") where.status = "APPROVED";
    const rows = await prisma.overtimeEntry.findMany({
      where,
      include: otInclude,
      orderBy: [{ work_date: "desc" }, { start_time: "asc" }, { id: "asc" }],
      take: 1000,
    });
    const sum = (s?: OvertimeStatus) => rows.filter((r) => !s || r.status === s).reduce((n, r) => n + r.minutes, 0);
    return res.status(200).json({
      from,
      to,
      totals: {
        entries: rows.length,
        pending: rows.filter((r) => r.status === "PENDING").length,
        approved_minutes: sum("APPROVED"),
        pending_minutes: sum("PENDING"),
      },
      entries: await markReturned("overtime", await serializeAll(rows)),
    });
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * PUT /api/overtime/:id — a correction, with its reason. The Production Manager or the Admin enters
 * the real logout of a missed one before deciding it; the Admin may set the hours of any entry that
 * was not rejected.
 */
export const editOvertime = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const parsed = overtimeEditSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { out_at, minutes, reason } = parsed.data;
    const me = req.user!;
    if (minutes !== undefined && me.role !== "ADMIN") throw new HttpError(403, "Only the Admin can change the hours.");
    const entry = await withAudit(me.id, async (tx) => {
      await lockRows(tx, "OvertimeEntry", [id]);
      const current = await tx.overtimeEntry.findUnique({ where: { id }, include: { attendance: true } });
      if (!current) throw new HttpError(404, "Overtime entry not found");
      if (current.user_id === me.id) throw new HttpError(403, "Someone else must change your own overtime.");
      if (current.status === "REJECTED") throw new HttpError(400, "A rejected entry cannot be changed.");
      await refusePaidDays(tx, dayKey(current.work_date));
      const edited = { edited_by: me.id, edited_at: new Date(), edit_reason: reason };
      if (minutes !== undefined) {
        const end = new Date(current.start_minute * 60_000 + minutes * 60_000).toISOString().slice(11, 16);
        return tx.overtimeEntry.update({ where: { id }, data: { ...edited, minutes, end_time: end }, include: otInclude });
      }
      const a = current.attendance;
      if (!a || !current.missed_logout) throw new HttpError(400, "Only a missed logout can be entered.");
      if (current.status !== "PENDING") throw new HttpError(400, "This overtime is already approved. The Admin can change its hours.");
      if (out_at! <= a.in_at) throw new HttpError(400, "The logout must be after the login.");
      if (out_at! > new Date()) throw new HttpError(400, "The logout cannot be in the future.");
      if (out_at!.getTime() - a.in_at.getTime() > OT_CLOSE_HOURS * 3_600_000) throw new HttpError(400, `The logout must be within ${OT_CLOSE_HOURS} hours of the login.`);
      await tx.attendance.update({
        where: { id: a.id },
        data: { status: "DONE", out_at, out_corrected: true, minutes: Math.round((out_at!.getTime() - a.in_at.getTime()) / 60_000), reviewed_by: me.id, reviewed_at: new Date(), review_note: reason },
      });
      return tx.overtimeEntry.update({
        where: { id },
        data: { ...edited, ...entryTimes(a.in_at, countedMinutes(a, out_at!)) },
        include: otInclude,
      });
    });
    if (entry.user_id) await notifyUser(entry.user_id, "Overtime hours changed", `Your overtime on ${fmtDay(dayKey(entry.work_date))} now counts ${formatMinutes(entry.minutes)}. Reason: ${sentence(reason)}`, "info", null, `overtime/${id}`).catch(() => {});
    return res.status(200).json((await serializeAll([entry]))[0]);
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * The Production Manager, or the Admin as backup, approves or rejects pending entries, one or many at
 * a time. With send_back the rejected ones go back to their people, to add remarks and send again.
 */
export const decideOvertime = async (req: Request, res: Response) => {
  try {
    const parsed = overtimeDecisionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { ids, status, reason } = parsed.data;
    const { entries, backs } = await withAudit(req.user!.id, async (tx) => {
      await lockRows(tx, "OvertimeEntry", ids);
      const rows = await tx.overtimeEntry.findMany({ where: { id: { in: ids } } });
      if (rows.some((r) => r.user_id === req.user!.id)) throw new HttpError(403, "Someone else must decide your own overtime.");
      // Rows typed by a manager before 2026-12-27 were always the Admin's to approve.
      if (req.user!.role !== "ADMIN" && rows.some((r) => !r.attendance_id && !r.from_punches)) throw new HttpError(403, "The Admin decides overtime that was typed in by hand.");
      if (rows.length !== new Set(ids).size) throw new HttpError(404, "Some of these entries no longer exist. Reload and try again.");
      const decided = rows.filter((r) => r.status !== "PENDING");
      if (decided.length) throw new HttpError(400, `${decided.length} of these entries ${decided.length === 1 ? "has" : "have"} already been decided. Reload and try again.`);
      if (status === "APPROVED") for (const day of new Set(rows.map((r) => dayKey(r.work_date)))) await refusePaidDays(tx, day);
      const nobody = status === "REJECTED" && sendsBack(req) ? rows.find((r) => !r.user_id) : undefined;
      if (nobody) throw new HttpError(400, `${await attendancePersonName(nobody)} has no CRM account, so it cannot be sent back. Approve or reject it.`);
      await tx.overtimeEntry.updateMany({
        where: { id: { in: ids } },
        data: { status, decided_by: req.user!.id, decided_at: new Date(), reject_reason: status === "REJECTED" ? reason : null },
      });
      const backs = new Map<number, Awaited<ReturnType<typeof recordReturn>>>();
      if (status === "REJECTED" && sendsBack(req))
        for (const r of rows) backs.set(r.id, await recordReturn(tx, { source: "overtime", ref_id: r.id, note: reason!, returned_by: req.user!.id, user_id: r.user_id }));
      return { entries: await tx.overtimeEntry.findMany({ where: { id: { in: ids } }, include: otInclude }), backs };
    });
    await Promise.all(
      entries.map((o) =>
        !o.user_id ? null : backs.has(o.id) ? tellSentBack(backs.get(o.id)!, req.user!, `overtime on ${fmtDay(dayKey(o.work_date))}`) : notifyUser(
          o.user_id,
          status === "APPROVED" ? "Overtime approved" : "Overtime rejected",
          `Your overtime on ${fmtDay(dayKey(o.work_date))}, ${o.start_time}–${o.end_time} (${formatMinutes(o.minutes)}), was ${status === "APPROVED" ? "approved." : `rejected. Reason: ${sentence(reason!)}`}`,
          status === "APPROVED" ? "success" : "warning",
          null,
          `overtime/${o.id}`,
        ).catch(() => {}),
      ),
    );
    return res.status(200).json({ entries: await serializeAll(entries) });
  } catch (err) {
    if (returnFailed(res, err)) return;
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// Field staff: their own overtime
// ---------------------------------------------------------------------------

export const myOvertime = async (req: Request, res: Response) => {
  try {
    const today = todayIST();
    const monthStart = `${today.slice(0, 7)}-01`;
    const rows = await prisma.overtimeEntry.findMany({
      where: { user_id: req.user!.id, work_date: { gte: parseDay(addDays(today, -60)) } },
      include: otInclude,
      orderBy: [{ work_date: "desc" }, { start_time: "asc" }],
    });
    const thisMonth = rows.filter((r) => dayKey(r.work_date) >= monthStart);
    return res.status(200).json({
      month: today.slice(0, 7),
      month_approved_minutes: thisMonth.filter((r) => r.status === "APPROVED").reduce((n, r) => n + r.minutes, 0),
      month_pending_minutes: thisMonth.filter((r) => r.status === "PENDING").reduce((n, r) => n + r.minutes, 0),
      entries: await markReturned("overtime", rows.map((o) => {
        const s = serializeOvertime(o, new Map());
        return {
          id: s.id,
          work_date: s.work_date,
          start_time: s.start_time,
          end_time: s.end_time,
          minutes: s.minutes,
          duration: s.duration,
          past_midnight: s.past_midnight,
          order_no: s.work_job?.order?.order_no ?? null,
          remarks: s.remarks,
          status: s.status,
          reject_reason: s.reject_reason,
          missed_logout: s.missed_logout,
          from_punches: s.from_punches,
          edit_reason: s.edit_reason,
        };
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
};
