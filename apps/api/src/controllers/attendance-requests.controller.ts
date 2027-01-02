import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { firstOpenDay } from "../services/attendance-fixes";
import { attendancePersonName, listedPeople } from "../services/attendance-people";
import { plainNumber } from "../services/bio-people";
import { notifyUser, sentence } from "../services/notifications.service";
import { dayOffName } from "../services/overtime";
import { requestPunchOvertime } from "../services/overtime-punches";
import { refusePaidDays } from "../services/payroll-month";
import { staffDays, type StaffDay } from "../services/staff-days";
import { deciderSays } from "../utils/approval-kinds";
import { getSetting } from "../utils/app-settings";
import { ownTimes, timingKind, timingOn } from "../utils/attendance-timing";
import { askedMonth } from "../utils/attendance-month";
import { ATTENDANCE_REQUEST_NAME, attendanceRequestWords, isPermission } from "../utils/attendance-requests";
import { isCsmStaff } from "../utils/csm-requests";
import { PayError } from "../utils/pay-error";
import { prisma } from "../utils/prisma";
import { isFieldRole, withRole } from "../utils/roles";
import { dayQuery } from "../utils/validators";
import { addDays, dayKey, daysBetween, parseDay, todayIST } from "../utils/work-allocation";

/**
 * Corrections of a day, and leave of office staff (owner, 2027-01-01). Everyone asks for their own
 * with a reason; Cost Control asks for others, among them the people without a CRM account. Only
 * the Admin approves, and the Admin may correct a day at once. The punch itself is never changed.
 * Leave of field staff stays with the Production Manager (leave.controller.ts), and a CSM's with
 * the CSM who covers it (csm-requests.controller.ts), until the days are over: then it is a correction
 * and comes here. Nothing changes in a month whose payroll is approved.
 *
 * Office staff and CSMs also ask to come late or to leave early, for a coming day, today, or a day
 * that is over (owner, 2027-01-02). Once approved, that mark is not one of the month's late days.
 */
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, what: string) => {
  if (returnFailed(res, err)) return;
  if (err instanceof HttpError || err instanceof PayError) return res.status(err.status).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
/** The Operations Head reads as an Admin does, but decides nothing here. */
const isAdmin = (u: { role: string; view_only?: boolean }) => u.role === "ADMIN" && !u.view_only;
/** Overtime that waits follows the day as it counts now. The timer does it too, so a failure here is no loss. */
const overtimeFollows = (r: Row) =>
  r.kind === "TIMES" ? requestPunchOvertime({ key: r.user_id ? `u${r.user_id}` : r.number!, day: dayKey(r.day) }).catch((err) => console.error("[attendance request] overtime:", err)) : null;
const quiet = (err: unknown) => console.error("[attendance request] notify:", err);
const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, "Request not found.");
  return id;
};
const read = <T extends z.ZodTypeAny>(schema: T, body: unknown): z.output<T> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? "Check the details.");
  return r.data;
};
const asUser = <T>(userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;
    return fn(tx);
  });

const LONGEST_MS = 20 * 3_600_000;
const MAX_LEAVE_DAYS = 60;
const AHEAD_DAYS = 120;

/* ------------------------------------------------------------------ whose day it is */

interface Who {
  /** As in services/staff-days.ts: "u12", or the number on the machine. */
  key: string;
  user_id: number | null;
  number: string | null;
  name: string;
  /** Field staff and CSMs ask for leave elsewhere. */
  office: boolean;
  /** Their hours decide, so there is no late to permit. */
  field: boolean;
}
const isOffice = (u: { role: string; extra_roles?: string[] }) => !isFieldRole(u.role) && !isCsmStaff(u as Parameters<typeof isCsmStaff>[0]);

async function whoFor(req: Request, body: { user_id?: number | null; number?: string | null }): Promise<Who> {
  const me = req.user!;
  if ((!body.user_id || body.user_id === me.id) && !body.number) return { key: `u${me.id}`, user_id: me.id, number: null, name: me.name, office: !isFieldRole(me.role) && me.role !== "CSM", field: isFieldRole(me.role) };
  if (!isAdmin(me) && me.role !== "COST_CONTROL_MANAGER") throw new HttpError(403, "You can ask only for your own days.");
  if (body.user_id) {
    const u = await prisma.user.findFirst({ where: { id: body.user_id, role: { not: "CLIENT" } }, select: { id: true, name: true, role: true, extra_roles: true } });
    if (!u) throw new HttpError(404, "Person not found.");
    return { key: `u${u.id}`, user_id: u.id, number: null, name: u.name, office: isOffice(u), field: isFieldRole(u.role) };
  }
  const number = plainNumber(body.number!);
  const p = await prisma.bioPerson.findUnique({ where: { number }, select: { name: true, user_id: true } });
  if (!p?.name) throw new HttpError(404, "This number has no name yet. Add it in the machine setup.");
  if (p.user_id) return whoFor(req, { user_id: p.user_id });
  return { key: number, user_id: null, number, name: p.name, office: true, field: false };
}

/** The days as they count now, none for someone nothing is known of. */
async function daysNow(who: Who, day: string, to = day): Promise<StaffDay[]> {
  const ask = { ...(who.user_id && { userIds: [who.user_id] }), openToday: true, csms: true };
  const find = async (payroll: boolean) => (await staffDays(parseDay(day), parseDay(addDays(to, 1)), { ...ask, payroll })).find((p) => p.key === who.key)?.days;
  // Payroll also lists the people who never punched.
  return (await find(false)) ?? (who.user_id ? await find(true) : undefined) ?? [];
}
/** A working day that can be made a full one: cut, missed, or with nothing recorded once it is over. */
const canBeFull = (d: StaffDay, today: string) =>
  !d.day_off && (d.status === "HALF_DAY" || d.status === "ABSENT" || ((d.status === null || d.status === "OVERTIME") && d.day < today && d.employed));

/* ------------------------------------------------------------------ asking */

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Give the time as hours and minutes.").nullish();
const person = { user_id: z.number().int().positive().nullish(), number: z.string().trim().min(1).max(30).nullish() };
const reason = z.string({ required_error: "Write the reason." }).trim().min(3, "Write the reason.").max(500);
const askBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("TIMES"), day: dayQuery, in_time: clock, out_time: clock, reason, ...person }),
  z.object({ kind: z.literal("FULL_DAY"), day: dayQuery, to_day: dayQuery.nullish(), reason, ...person }),
  z.object({ kind: z.literal("LEAVE"), day: dayQuery, to_day: dayQuery.nullish(), reason, ...person }),
  z.object({ kind: z.literal("LATE"), day: dayQuery, reason, ...person }),
  z.object({ kind: z.literal("EARLY"), day: dayQuery, reason, ...person }),
]);
type Ask = z.output<typeof askBody>;
/** Only a full day and leave can be asked for several days at once. */
const lastDay = (ask: Ask) => ("to_day" in ask && ask.to_day) || ask.day;

const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);

/** Both times of the day, filled in from the punches where only one was given. */
function timesOf(ask: Extract<Ask, { kind: "TIMES" }>, now: StaffDay | undefined): { in_at: Date; out_at: Date } {
  const had = { in_at: now?.in_at ? new Date(now.in_at) : null, out_at: now?.out_at ? new Date(now.out_at) : null };
  if (!ask.in_time && !ask.out_time) throw new HttpError(400, "Give the time in, the time out, or both.");
  const in_at = ask.in_time ? at(ask.day, ask.in_time) : had.in_at;
  if (!in_at) throw new HttpError(400, "Give the time in as well: there is no punch for it.");
  let out_at = had.out_at;
  if (ask.out_time) {
    out_at = at(ask.day, ask.out_time);
    // Work past midnight ends on the next date.
    if (out_at <= in_at) out_at = at(addDays(ask.day, 1), ask.out_time);
  } else if (!out_at && had.in_at && had.in_at > in_at) out_at = had.in_at; // The only punch was the one on the way out.
  if (!out_at) throw new HttpError(400, "Give the time out as well: there is no punch for it.");
  if (out_at <= in_at) throw new HttpError(400, "The time out must be after the time in.");
  if (out_at.getTime() - in_at.getTime() > LONGEST_MS) throw new HttpError(400, "That is more than 20 hours. Check both times.");
  if (out_at.getTime() > Date.now()) throw new HttpError(400, "The time out has not come yet.");
  if (in_at.getTime() === had.in_at?.getTime() && out_at.getTime() === had.out_at?.getTime()) throw new HttpError(409, "The day already has these times.");
  return { in_at, out_at };
}

/** A day that is over has to be marked late, or as left early, to be permitted; so has today once the person is in. */
function checkPermission(kind: "LATE" | "EARLY", who: Who, day: string, now: StaffDay | undefined) {
  if (who.field) throw new HttpError(400, "For field staff the hours worked decide, so there is nothing to permit.");
  const today = todayIST();
  if (day > today || (day === today && (kind === "EARLY" || !now?.in_at))) return;
  if (kind === "LATE" ? now?.late : now?.early) return;
  const short = now?.status === "HALF_DAY" || now?.status === "ABSENT";
  throw new HttpError(409, `This day is not marked ${kind === "LATE" ? "late" : "as left early"}.${short ? " Ask for it to count as present instead." : ""}`);
}

function checkReach(ask: Ask, admin: boolean) {
  const today = todayIST();
  if (!admin && ask.day < firstOpenDay(today)) throw new HttpError(400, "Only this month and the last one can be corrected.");
  const to = lastDay(ask);
  if ((ask.kind === "TIMES" || ask.kind === "FULL_DAY") && to > today) throw new HttpError(400, "That day has not come yet.");
  if (to < ask.day) throw new HttpError(400, "The last day is before the first day.");
  if (daysBetween(ask.day, to) + 1 > MAX_LEAVE_DAYS) throw new HttpError(400, `One request can be up to ${MAX_LEAVE_DAYS} days.`);
  if (daysBetween(today, to) > AHEAD_DAYS) throw new HttpError(400, `Pick days within the next ${AHEAD_DAYS} days.`);
}

const include = {
  user: { select: { id: true, name: true, role: true } },
  asker: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
} satisfies Prisma.AttendanceRequestInclude;
type Row = Prisma.AttendanceRequestGetPayload<{ include: typeof include }>;

async function shape(rows: Row[], me: number) {
  const names = await listedPeople(rows);
  return markReturned("attendance", rows.map(({ user, day, to_day, ...r }) => ({
    ...r,
    key: user ? `u${user.id}` : r.number!,
    name: user?.name ?? names.get(r.number!)?.name ?? r.number!,
    role: user?.role ?? names.get(r.number!)?.designation ?? "",
    day: dayKey(day),
    to_day: dayKey(to_day),
    days: daysBetween(dayKey(day), dayKey(to_day)) + 1,
    /** The person's own, whoever asked. */
    mine: r.user_id === me,
  })));
}
const one = async (row: Row, me: number) => (await shape([row], me))[0]!;

const samePerson = (r: { user_id: number | null; number: string | null }) => (r.user_id ? { user_id: r.user_id } : { number: r.number });
/** One at a time per person, so the same day is never asked for twice at once. */
const lock = (tx: Prisma.TransactionClient, r: { user_id: number | null; number: string | null }) => tx.$executeRaw`SELECT pg_advisory_xact_lock(7227, hashtext(${r.user_id ? `u${r.user_id}` : r.number!}))`;
/** A day has one correction: the newest the Admin approved. */
const replaceOlder = (tx: Prisma.TransactionClient, row: Row) =>
  row.kind !== "TIMES" && row.kind !== "FULL_DAY"
    ? null
    : tx.attendanceRequest.updateMany({ where: { ...samePerson(row), id: { not: row.id }, kind: { in: ["TIMES", "FULL_DAY"] }, day: { gte: row.day }, to_day: { lte: row.to_day }, status: "APPROVED" }, data: { status: "CANCELLED", decision_note: "Replaced by a newer correction." } });

/** The person, and whoever asked for them. */
const tell = (row: Row, by: number, title: string, body: string, tone: string) =>
  Promise.all([...new Set([row.user_id, row.asked_by])].filter((x): x is number => !!x && x !== by).map((id) => notifyUser(id, title, body, tone, null, id === row.user_id ? `my-attendance/${row.id}` : "attendance"))).catch(quiet);

/** Only the Admins: nobody else decides these. */
async function tellAdmins(title: string, body: string, link: string) {
  const admins = await prisma.user.findMany({ where: { ...withRole("ADMIN"), is_active: true }, select: { id: true } });
  await Promise.all(admins.map((a) => notifyUser(a.id, title, body, "info", null, link)));
}

/** POST /api/attendance-requests */
export const askAttendance = async (req: Request, res: Response) => {
  try {
    const me = req.user!;
    const ask = read(askBody, req.body);
    const who = await whoFor(req, ask);
    const admin = isAdmin(me) && who.user_id !== me.id;
    const last = lastDay(ask);
    // How far back is for one's own days. For others the month's payroll sets the limit.
    checkReach(ask, isAdmin(me) || who.user_id !== me.id);
    if (ask.kind === "LEAVE" && !who.office && (who.user_id === me.id || last >= todayIST()))
      throw new HttpError(400, who.user_id === me.id ? "Ask for your leave on the Leave page." : "Field staff and CSMs ask for leave on their own Leave page. Only days that are over can be entered here.");
    const now = ask.kind === "LEAVE" ? [] : await daysNow(who, ask.day, last);
    if (ask.kind === "FULL_DAY") {
      const working = now.filter((d) => !d.day_off);
      if (!working.length || !working.every((d) => canBeFull(d, todayIST()))) throw new HttpError(409, last === ask.day ? "Only a half day, an absent day or a past working day with nothing recorded can be asked to count in full." : "Some of these days already count, so ask for them one by one.");
    }
    if (isPermission(ask.kind)) checkPermission(ask.kind, who, ask.day, now[0]);
    const times = ask.kind === "TIMES" ? timesOf(ask, now[0]) : null;
    const [day, to_day] = [parseDay(ask.day), parseDay(last)];

    const row = await asUser(me.id, async (tx) => {
      await lock(tx, who);
      await refusePaidDays(tx, ask.day, last);
      const off = isPermission(ask.kind) ? await dayOffName(tx, ask.day) : null;
      if (off) throw new HttpError(400, `${off} is a day off, so nobody is late on it.`);
      const clash = await tx.attendanceRequest.findFirst({
        where: {
          ...samePerson(who), day: { lte: to_day }, to_day: { gte: day },
          ...(ask.kind === "TIMES" || ask.kind === "FULL_DAY" ? { kind: { in: ["TIMES", "FULL_DAY"] }, status: "PENDING" } : { kind: ask.kind, status: { in: ["PENDING", "APPROVED"] } }),
        },
      });
      // The Admin's own correction answers the one that waits.
      if (clash && admin && clash.status === "PENDING") throw new HttpError(409, "A request for this day already waits for you. Approve or reject it.");
      if (clash && isPermission(ask.kind)) throw new HttpError(409, `${ATTENDANCE_REQUEST_NAME[ask.kind]} for this day is already ${clash.status === "APPROVED" ? "given" : "asked for"}.`);
      if (clash) throw new HttpError(409, ask.kind === "LEAVE" ? `Leave is already asked for on ${attendanceRequestWords(clash)}.` : "A request for this day already waits for the Admin.");
      const made = await tx.attendanceRequest.create({
        data: {
          user_id: who.user_id, number: who.number, kind: ask.kind, day, to_day, reason: ask.reason, asked_by: me.id, ...times,
          ...(admin && { status: "APPROVED" as const, decided_by: me.id, decided_at: new Date() }),
        },
        include,
      });
      if (admin) await replaceOlder(tx, made);
      await resolveReturn(tx, req, "attendance", made.id);
      return made;
    });
    const what = attendanceRequestWords(row);
    if (admin) await overtimeFollows(row);
    if (admin) await tell(row, me.id, row.kind === "LEAVE" ? "Leave recorded" : isPermission(row.kind) ? `${ATTENDANCE_REQUEST_NAME[row.kind]} given` : "Attendance corrected", `${deciderSays(me)} entered it. ${what}. Reason: ${sentence(row.reason)}`, "info");
    else await tellAdmins(`${ATTENDANCE_REQUEST_NAME[row.kind]}: ${who.name}`, `${what}. ${sentence(row.reason)}${who.user_id === me.id ? "" : ` Asked by ${me.name}.`}`, `approvals/other/att-${row.id}`).catch(quiet);
    return res.status(201).json({ request: await one(row, me.id) });
  } catch (err) {
    return fail(res, err, "askAttendance");
  }
};

/* ------------------------------------------------------------------ lists */

/** GET /api/attendance-requests/mine?month=: a person's own requests, the coming ones too, and for office staff their calendar. */
export const myAttendanceRequests = async (req: Request, res: Response) => {
  try {
    const me = req.user!;
    const { month, from, to } = askedMonth(req.query.month);
    const office = !isFieldRole(me.role) && me.role !== "CSM";
    const [timings, mine, rows, people, linked] = await Promise.all([
      getSetting("attendance_timing"),
      prisma.personTiming.findMany({ where: { user_id: me.id } }),
      prisma.attendanceRequest.findMany({ where: { user_id: me.id, OR: [{ day: { lt: to }, to_day: { gte: from } }, { status: "PENDING" }, { status: "APPROVED", day: { gt: parseDay(todayIST()) } }] }, include, orderBy: [{ day: "desc" }, { id: "desc" }] }),
      office ? staffDays(from, to, { userIds: [me.id], openToday: true, csms: true }) : [],
      prisma.bioPerson.findFirst({ where: { user_id: me.id }, select: { id: true } }),
    ]);
    // The timing they are late by, their own or their role's.
    const ofRole = timingOn(timings, todayIST())[timingKind(isFieldRole(me.role) ? "FIELD" : me.role === "CSM" ? "CSM" : "OFFICE", me.role)];
    const timing = ownTimes(mine, todayIST()) ?? ofRole;
    return res.json({ month, today: todayIST(), days: people[0]?.days ?? [], linked: !!linked, timing, requests: await shape(rows, me.id) });
  } catch (err) {
    return fail(res, err, "myAttendanceRequests");
  }
};

/** GET /api/attendance-requests?view=waiting or ?month=: everyone's, for the Admin and Cost Control, with each day as it counts now. */
export const listAttendanceRequests = async (req: Request, res: Response) => {
  try {
    const waiting = req.query.view === "waiting";
    const { month, from, to } = askedMonth(req.query.month);
    const rows = await prisma.attendanceRequest.findMany({
      where: waiting ? { status: "PENDING" } : { day: { lt: to }, to_day: { gte: from } },
      include,
      orderBy: waiting ? { created_at: "asc" } : [{ day: "desc" }, { id: "desc" }],
      take: 500,
    });
    // A coming day has nothing to show yet.
    const open = rows.filter((r) => r.status === "PENDING" && r.kind !== "LEAVE" && dayKey(r.day) <= todayIST()).map((r) => dayKey(r.day)).sort();
    const people = open.length ? await staffDays(parseDay(open[0]!), parseDay(addDays(open[open.length - 1]!, 1)), { openToday: true, csms: true }) : [];
    const days = new Map(people.flatMap((p) => p.days.map((d) => [`${p.key} ${d.day}`, d])));
    const list = await shape(rows, req.user!.id);
    return res.json({ month, today: todayIST(), requests: list.map((r) => ({ ...r, now: days.get(`${r.key} ${r.day}`) ?? null })) });
  } catch (err) {
    return fail(res, err, "listAttendanceRequests");
  }
};

/* ------------------------------------------------------------------ deciding */

const noteBody = z.object({ note: z.string().trim().max(500, "A note can be up to 500 letters.").nullish() });

const decide = (approve: boolean) => async (req: Request, res: Response) => {
  try {
    const me = req.user!;
    const id = idOf(req.params.id);
    const note = read(noteBody, req.body).note || null;
    if (!approve && (note?.length ?? 0) < 3) throw new HttpError(400, "Say why you are rejecting it.");
    const { row, back } = await asUser(me.id, async (tx) => {
      const r = await tx.attendanceRequest.findUnique({ where: { id } });
      if (!r) throw new HttpError(404, "Request not found.");
      if (r.user_id === me.id) throw new HttpError(403, "Another Admin must decide your own request.");
      await lock(tx, r);
      if (approve) await refusePaidDays(tx, dayKey(r.day), dayKey(r.to_day));
      const { count } = await tx.attendanceRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: approve ? "APPROVED" : "REJECTED", decided_by: me.id, decided_at: new Date(), decision_note: note } });
      if (!count) throw new HttpError(409, "This request is already decided.");
      const row = await tx.attendanceRequest.findUniqueOrThrow({ where: { id }, include });
      if (approve) await replaceOlder(tx, row);
      const back = !approve && sendsBack(req) ? await recordReturn(tx, { source: "attendance", ref_id: id, note: note!, returned_by: me.id, user_id: r.asked_by }) : null;
      return { row, back };
    });
    if (approve) await overtimeFollows(row);
    const what = `${ATTENDANCE_REQUEST_NAME[row.kind]}, ${attendanceRequestWords(row)}`;
    if (back) await tellSentBack(back, me, what);
    else await tell(row, me.id, `${ATTENDANCE_REQUEST_NAME[row.kind]} ${approve ? "approved" : "rejected"}`, `${attendanceRequestWords(row)}. ${deciderSays(me)} ${approve ? "approved" : "rejected"} it.${note ? ` Note: ${sentence(note)}` : ""}`, approve ? "success" : "warning");
    return res.json({ request: await one(row, me.id) });
  } catch (err) {
    return fail(res, err, "decideAttendance");
  }
};
export const approveAttendance = decide(true);
export const rejectAttendance = decide(false);

/**
 * POST /api/attendance-requests/:id/cancel: one still waiting, by the person or whoever asked; leave
 * or permission for a day that has not come, by the person; anything approved, by the Admin, and the day counts as before.
 */
export const cancelAttendance = async (req: Request, res: Response) => {
  try {
    const me = req.user!;
    const id = idOf(req.params.id);
    const { row, was } = await asUser(me.id, async (tx) => {
      const r = await tx.attendanceRequest.findUnique({ where: { id } });
      const own = r && (r.user_id === me.id || r.asked_by === me.id);
      if (!r || (!own && !isAdmin(me))) throw new HttpError(404, "Request not found.");
      if (r.status !== "PENDING" && r.status !== "APPROVED") throw new HttpError(409, "This request is already closed.");
      const ahead = (r.kind === "LEAVE" || isPermission(r.kind)) && dayKey(r.day) > todayIST();
      if (r.status === "APPROVED" && (!isAdmin(me) || r.user_id === me.id) && !ahead) throw new HttpError(403, "This is approved. Ask the Admin to undo it.");
      if (r.status === "APPROVED") await refusePaidDays(tx, dayKey(r.day), dayKey(r.to_day));
      const { count } = await tx.attendanceRequest.updateMany({ where: { id, status: r.status }, data: { status: "CANCELLED" } });
      if (!count) throw new HttpError(409, "This request has changed. Reload the page.");
      return { row: await tx.attendanceRequest.findUniqueOrThrow({ where: { id }, include }), was: r.status };
    });
    if (was === "APPROVED") await overtimeFollows(row);
    if (isAdmin(me)) await tell(row, me.id, `${ATTENDANCE_REQUEST_NAME[row.kind]} cancelled`, `${attendanceRequestWords(row)}. ${deciderSays(me)} cancelled it.`, "warning");
    else if (was === "APPROVED") await tellAdmins(`${ATTENDANCE_REQUEST_NAME[row.kind]} cancelled: ${await attendancePersonName(row)}`, `${attendanceRequestWords(row)}. ${row.kind === "LEAVE" ? "They will be at work." : "They do not need it any more."}`, "attendance").catch(quiet);
    return res.json({ request: await one(row, me.id) });
  } catch (err) {
    return fail(res, err, "cancelAttendance");
  }
};
