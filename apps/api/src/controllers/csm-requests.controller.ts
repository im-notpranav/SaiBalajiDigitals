import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { withRole } from "../utils/roles";
import { csmBranch } from "../utils/branches";
import { deciderSays } from "../utils/approval-kinds";
import { coveredBy } from "../utils/csm-cover";
import { CSM_DAY_NAME, CSM_LEAVE_LIVE, CSM_LEAVE_WAITING, CSM_STAFF, csmDailyLogin } from "../utils/csm-requests";
import { dayQuery } from "../utils/validators";
import { addDays, dayKey, daysBetween, parseDay, todayIST } from "../utils/work-allocation";
import { closeMissedLogouts } from "../services/attendance";
import { csmDays, csmTotals } from "../services/csm-days";
import { addLeaveCalls, dropLeaveCalls, leaveDates } from "../services/csm-leave";
import { notifyApprovers } from "../services/approval-alerts";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { notifyRole, notifyUser, sentence } from "../services/notifications.service";

/**
 * What a CSM asks the Admin for about their own days (owner, 2026-12-30): a visit to a client or a
 * site, a day without the uniform, and leave. Leave needs a second CSM who accepts to cover it
 * before the Admin decides; an urgent one the Admin may approve with a cover of their choice.
 */
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, what: string) => {
  if (returnFailed(res, err)) return;
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  const text = String((err as Error)?.message ?? "");
  // Two requests at the same moment: the database keeps one.
  if (/CsmLeave_no_overlap|CsmDayRequest_one_no_uniform|23P01|P2002/.test(text) || (err as { code?: string })?.code === "P2002")
    return res.status(409).json({ message: "You already asked for one of these days." });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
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
const monthRange = (raw: unknown) => {
  const month = typeof raw === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : todayIST().slice(0, 7);
  const [y, m] = month.split("-").map(Number) as [number, number];
  return { month, from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 1)) };
};
const quiet = (what: string) => (err: unknown) => console.error(`[csm] ${what}:`, err);
const person = { select: { id: true, name: true } } as const;
const noteBody = z.object({ note: z.string().trim().max(500, "A note can be up to 500 letters.").optional().nullable() });
const reasonText = z.string({ required_error: "Write the reason." }).trim().min(3, "Write the reason.").max(500);
const AHEAD_DAYS = 120;
const inReach = (day: string) => {
  if (day < todayIST()) throw new HttpError(400, "Pick today or a later day.");
  if (daysBetween(todayIST(), day) > AHEAD_DAYS) throw new HttpError(400, `Pick a day within the next ${AHEAD_DAYS} days.`);
};
const dayText = (d: Date) => leaveDates({ from_date: d, to_date: d });

/* ------------------------------------------------------------------ visits and no-uniform days */

const dayInclude = { user: person, decider: person, attendance: { select: { id: true, status: true, in_at: true, out_at: true } } } satisfies Prisma.CsmDayRequestInclude;
type DayRow = Prisma.CsmDayRequestGetPayload<{ include: typeof dayInclude }>;
const dayOut = (r: DayRow, taken?: number) => ({ ...r, day: dayKey(r.day), kind_name: CSM_DAY_NAME[r.kind], ...(taken === undefined ? {} : { taken_this_month: taken }) });

/** How many no-uniform days each of these CSMs was allowed in the month of the day asked for. */
export async function uniformsTaken(rows: { id: number; user_id: number; day: Date; kind: string }[]): Promise<Map<number, number>> {
  const asks = rows.filter((r) => r.kind === "NO_UNIFORM");
  if (!asks.length) return new Map();
  const had = await prisma.csmDayRequest.findMany({
    where: { kind: "NO_UNIFORM", status: "APPROVED", user_id: { in: [...new Set(asks.map((r) => r.user_id))] } },
    select: { id: true, user_id: true, day: true },
  });
  const month = (d: Date) => dayKey(d).slice(0, 7);
  return new Map(asks.map((r) => [r.id, had.filter((h) => h.id !== r.id && h.user_id === r.user_id && month(h.day) === month(r.day)).length]));
}

const dayBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("NO_UNIFORM"), day: dayQuery, reason: reasonText }),
  z.object({
    kind: z.literal("VISIT"),
    day: dayQuery,
    reason: z.string({ required_error: "Write the purpose of the visit." }).trim().min(3, "Write the purpose of the visit.").max(500),
    client_name: z.string({ required_error: "Pick the client." }).trim().min(2, "Pick the client.").max(200),
    area: z.string({ required_error: "Write the area." }).trim().min(2, "Write the area.").max(200),
  }),
]);

/** POST /api/csm-requests/days */
export const askDay = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const d = read(dayBody, req.body);
    inReach(d.day);
    const day = parseDay(d.day);
    const row = await asUser(user.id, async (tx) => {
      const same = await tx.csmDayRequest.findFirst({
        where: { user_id: user.id, kind: d.kind, day, status: { in: ["PENDING", "APPROVED"] }, ...(d.kind === "VISIT" ? { client_name: { equals: d.client_name, mode: "insensitive" }, area: { equals: d.area, mode: "insensitive" } } : {}) },
      });
      if (same) throw new HttpError(409, d.kind === "VISIT" ? "You already asked for this visit." : "You already asked for this day.");
      const made = await tx.csmDayRequest.create({
        data: { user_id: user.id, kind: d.kind, day, reason: d.reason, ...(d.kind === "VISIT" ? { client_name: d.client_name, area: d.area } : {}) },
        include: dayInclude,
      });
      await resolveReturn(tx, req, "csm_day", made.id);
      return made;
    });
    await notifyApprovers({
      kinds: [row.kind === "VISIT" ? "CSM_VISIT" : "NO_UNIFORM"],
      parties: [user.id],
      title: `${CSM_DAY_NAME[row.kind]}: ${user.name}`,
      body: `${dayText(row.day)}${row.kind === "VISIT" ? `, ${row.client_name}, ${row.area}` : ""}. ${sentence(row.reason)}`,
      tone: "info",
      adminLink: `approvals/other/day-${row.id}`,
      item: `csm_day/${row.id}`,
    }).catch(quiet("notify"));
    return res.status(201).json({ request: dayOut(row) });
  } catch (err) {
    return fail(res, err, "askDay");
  }
};

/** GET /api/csm-requests/days?month=&view=waiting: a CSM's own; everyone's for the Admin. */
export const listDays = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { month, from, to } = monthRange(req.query.month);
    const mine = user.role === "CSM" ? { user_id: user.id } : {};
    const waiting = req.query.view === "waiting";
    const rows = await prisma.csmDayRequest.findMany({
      // What still waits is shown whatever its month.
      where: { ...mine, ...(waiting ? { status: "PENDING" } : { OR: [{ day: { gte: from, lt: to } }, { status: "PENDING" }] }) },
      include: dayInclude,
      orderBy: waiting ? { created_at: "asc" } : [{ day: "desc" }, { id: "desc" }],
      take: 500,
    });
    const taken = await uniformsTaken(rows);
    return res.json({ month, today: todayIST(), requests: await markReturned("csm_day", rows.map((r) => dayOut(r, taken.get(r.id)))) });
  } catch (err) {
    return fail(res, err, "listDays");
  }
};

const decideDay = (approve: boolean) => async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const note = read(noteBody, req.body).note || null;
    if (!approve && (note?.length ?? 0) < 3) throw new HttpError(400, "Say why you are rejecting it.");
    const { row, back } = await asUser(user.id, async (tx) => {
      const r = await tx.csmDayRequest.findUnique({ where: { id } });
      if (!r) throw new HttpError(404, "Request not found.");
      if (r.user_id === user.id) throw new HttpError(403, "Someone else must decide your own request.");
      if (approve && dayKey(r.day) < todayIST()) throw new HttpError(409, "This day is over. Reject it, or let the CSM withdraw it.");
      const { count } = await tx.csmDayRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: approve ? "APPROVED" : "REJECTED", decided_by: user.id, decided_at: new Date(), decision_note: note } });
      if (!count) throw new HttpError(409, "This request is already decided.");
      const back = !approve && sendsBack(req) ? await recordReturn(tx, { source: "csm_day", ref_id: id, note: note!, returned_by: user.id, user_id: r.user_id }) : null;
      return { row: await tx.csmDayRequest.findUniqueOrThrow({ where: { id }, include: dayInclude }), back };
    });
    const what = CSM_DAY_NAME[row.kind];
    if (back) await tellSentBack(back, user, `${what} on ${dayText(row.day)}`);
    else await notifyUser(
      row.user_id,
      `${what} ${approve ? "approved" : "rejected"}: ${dayText(row.day)}`,
      `${deciderSays(user)} ${approve ? "approved" : "rejected"} it.${approve && row.kind === "VISIT" ? " Log in with a photo when you reach, and log out when you finish." : ""}${note ? ` Note: ${sentence(note)}` : ""}`,
      approve ? "success" : "warning",
      null,
      "my-days",
    ).catch(quiet("notify"));
    return res.json({ request: dayOut(row) });
  } catch (err) {
    return fail(res, err, "decideDay");
  }
};
export const approveDay = decideDay(true);
export const rejectDay = decideDay(false);

/** POST /api/csm-requests/days/:id/cancel: by the CSM, until the day is over or the visit has begun. */
export const cancelDay = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const row = await asUser(user.id, async (tx) => {
      const r = await tx.csmDayRequest.findUnique({ where: { id }, include: { attendance: { select: { id: true } } } });
      if (!r || r.user_id !== user.id) throw new HttpError(404, "Request not found.");
      if (r.attendance) throw new HttpError(409, "You already logged in for this visit.");
      if (r.status === "APPROVED" && dayKey(r.day) < todayIST()) throw new HttpError(409, "This day is over.");
      const { count } = await tx.csmDayRequest.updateMany({ where: { id, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "CANCELLED" } });
      if (!count) throw new HttpError(409, "This request is already closed.");
      return tx.csmDayRequest.findUniqueOrThrow({ where: { id }, include: dayInclude });
    });
    return res.json({ request: dayOut(row) });
  } catch (err) {
    return fail(res, err, "cancelDay");
  }
};

/* ------------------------------------------------------------------ leave */

const leaveInclude = { user: person, cover: person, decider: person } satisfies Prisma.CsmLeaveInclude;
type LeaveRow = Prisma.CsmLeaveGetPayload<{ include: typeof leaveInclude }>;
const MAX_LEAVE_DAYS = 60;

export const leaveOut = (l: LeaveRow, me?: number) => {
  const [from, to, today] = [dayKey(l.from_date), dayKey(l.to_date), todayIST()];
  return {
    ...l,
    from_date: from,
    to_date: to,
    days: daysBetween(from, to) + 1,
    waiting: l.status === "WITH_ADMIN" || (l.urgent && (l.status === "WITH_COVER" || l.status === "COVER_REFUSED")),
    now: l.status === "APPROVED" && from <= today && to >= today,
    mine: l.user_id === me,
    /** For the CSM asked to cover it. */
    can_answer: l.cover_id === me && l.status === "WITH_COVER" && to >= today,
    can_pick_cover: l.user_id === me && l.status === "COVER_REFUSED" && to >= today,
    can_cancel: l.user_id === me && ["WITH_COVER", "COVER_REFUSED", "WITH_ADMIN", "APPROVED"].includes(l.status) && to >= today,
  };
};

/** The CSMs who may cover these dates: of the same branch, at work, and not away themselves. */
async function coversFor(db: Prisma.TransactionClient | typeof prisma, userId: number, from: Date, to: Date) {
  const branch = await csmBranch(db, userId);
  const people = await db.user.findMany({ where: { ...withRole("CSM"), is_active: true, deleted_at: null, id: { not: userId } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const here = [];
  for (const p of people) if ((await csmBranch(db, p.id)) === branch) here.push(p);
  const overlap = { ...CSM_LEAVE_LIVE, from_date: { lte: to }, to_date: { gte: from } };
  const away = await db.csmLeave.findMany({ where: { ...overlap, user_id: { in: here.map((p) => p.id) } }, select: { user_id: true } });
  return here.filter((p) => !away.some((a) => a.user_id === p.id));
}

async function coverOr400(db: Prisma.TransactionClient, userId: number, coverId: number, from: Date, to: Date) {
  const cover = (await coversFor(db, userId, from, to)).find((p) => p.id === coverId);
  if (!cover) throw new HttpError(400, "This CSM cannot cover these days. Pick another one.");
  return cover;
}

/** GET /api/csm-requests/leaves/covers?from=&to=&user_id= */
export const listCovers = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { from, to } = read(z.object({ from: dayQuery, to: dayQuery }), req.query);
    const userId = user.role === "CSM" ? user.id : idOf(req.query.user_id);
    return res.json({ people: await coversFor(prisma, userId, parseDay(from), parseDay(to)) });
  } catch (err) {
    return fail(res, err, "listCovers");
  }
};

const askCover = (l: LeaveRow) =>
  notifyUser(l.cover_id!, `Cover for ${l.user.name}?`, `${l.user.name} asks for leave on ${leaveDates(l)} and picked you to cover their work. Accept or refuse.${l.urgent ? " It is urgent." : ""}`, "warning", null, `csm-leave/${l.id}`).catch(quiet("notify"));
const tellAdmin = (l: LeaveRow, body: string) =>
  notifyApprovers({
    kinds: ["CSM_LEAVE"],
    parties: [l.user_id, l.cover_id],
    title: `${l.urgent ? "Urgent leave" : "Leave"}: ${l.user.name}, ${leaveDates(l)}`,
    body,
    adminLink: `approvals/other/leave-${l.id}`,
    item: `csm_leave/${l.id}`,
  }).catch(quiet("notify"));

const leaveBody = z.object({ from: dayQuery, to: dayQuery, reason: reasonText, cover_id: z.number({ required_error: "Pick the CSM who covers your work." }).int().positive(), urgent: z.boolean().default(false) });

/** POST /api/csm-requests/leaves */
export const askLeave = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const d = read(leaveBody, req.body);
    inReach(d.from);
    if (d.to < d.from) throw new HttpError(400, "The last day is before the first day.");
    if (daysBetween(d.from, d.to) + 1 > MAX_LEAVE_DAYS) throw new HttpError(400, `One request can be up to ${MAX_LEAVE_DAYS} days.`);
    const [from, to] = [parseDay(d.from), parseDay(d.to)];
    const row = await asUser(user.id, async (tx) => {
      const over = { from_date: { lte: to }, to_date: { gte: from } };
      const own = await tx.csmLeave.findFirst({ where: { ...CSM_LEAVE_LIVE, ...over, user_id: user.id } });
      if (own) throw new HttpError(409, `You already asked for leave on ${leaveDates(own)}.`);
      const covering = await tx.csmLeave.findFirst({ where: { ...over, cover_id: user.id, OR: [{ status: "APPROVED" }, { status: "WITH_ADMIN" }] }, include: { user: person } });
      if (covering) throw new HttpError(409, `You cover ${covering.user.name}'s work on ${leaveDates(covering)}. Ask the Admin to change that first.`);
      await coverOr400(tx, user.id, d.cover_id, from, to);
      const made = await tx.csmLeave.create({ data: { user_id: user.id, from_date: from, to_date: to, reason: d.reason, urgent: d.urgent, cover_id: d.cover_id }, include: leaveInclude });
      await resolveReturn(tx, req, "csm_leave", made.id);
      return made;
    });
    await askCover(row);
    if (row.urgent) await tellAdmin(row, `${sentence(row.reason)} ${row.cover?.name} has not answered yet. You may approve it with them or pick another CSM.`);
    return res.status(201).json({ leave: leaveOut(row, user.id) });
  } catch (err) {
    return fail(res, err, "askLeave");
  }
};

/** GET /api/csm-requests/leaves?view=waiting: a CSM's own and those they are asked to cover; all for the Admin. */
export const listLeaves = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const where: Prisma.CsmLeaveWhereInput = user.role === "CSM" ? { OR: [{ user_id: user.id }, { cover_id: user.id }] } : req.query.view === "waiting" ? CSM_LEAVE_WAITING : {};
    const rows = await prisma.csmLeave.findMany({ where, include: leaveInclude, orderBy: req.query.view === "waiting" ? { created_at: "asc" } : [{ from_date: "desc" }, { id: "desc" }], take: 300 });
    return res.json({ today: todayIST(), leaves: await markReturned("csm_leave", rows.map((l) => leaveOut(l, user.id))) });
  } catch (err) {
    return fail(res, err, "listLeaves");
  }
};

/** Moves a leave on from the states it may be in, or says why not. */
async function move(tx: Prisma.TransactionClient, id: number, from: LeaveRow["status"][], data: Prisma.CsmLeaveUncheckedUpdateManyInput) {
  const { count } = await tx.csmLeave.updateMany({ where: { id, status: { in: from } }, data });
  if (!count) throw new HttpError(409, "This request has changed. Reload the page.");
  return tx.csmLeave.findUniqueOrThrow({ where: { id }, include: leaveInclude });
}
const notOver = (l: { to_date: Date }) => {
  if (dayKey(l.to_date) < todayIST()) throw new HttpError(409, "These days are over.");
};

/** POST /api/csm-requests/leaves/:id/accept | /refuse: by the CSM asked to cover it. */
export const answerCover = (accept: boolean) => async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const note = read(noteBody, req.body).note || null;
    if (!accept && (note?.length ?? 0) < 3) throw new HttpError(400, "Say why you cannot cover it.");
    const row = await asUser(user.id, async (tx) => {
      const l = await tx.csmLeave.findUnique({ where: { id } });
      if (!l || l.cover_id !== user.id) throw new HttpError(404, "Request not found.");
      if (l.status !== "WITH_COVER") throw new HttpError(409, "You already answered, or the request was withdrawn.");
      notOver(l);
      if (accept) await coverOr400(tx, l.user_id, user.id, l.from_date, l.to_date);
      return move(tx, id, ["WITH_COVER"], accept ? { status: "WITH_ADMIN", accepted_at: new Date(), cover_note: note } : { status: "COVER_REFUSED", cover_note: note });
    });
    await notifyUser(
      row.user_id,
      accept ? `${user.name} covers your leave` : `${user.name} cannot cover your leave`,
      accept ? `Your leave on ${leaveDates(row)} now waits for the Admin.` : `${sentence(note!)} Pick another CSM for ${leaveDates(row)}.`,
      accept ? "info" : "warning",
      null,
      `csm-leave/${id}`,
    ).catch(quiet("notify"));
    if (accept) await tellAdmin(row, `${sentence(row.reason)} ${user.name} agreed to cover the work.`);
    else if (row.urgent) await tellAdmin(row, `${user.name} cannot cover it. Pick another CSM and approve, or reject it.`);
    return res.json({ leave: leaveOut(row, user.id) });
  } catch (err) {
    return fail(res, err, "answerCover");
  }
};

/** POST /api/csm-requests/leaves/:id/cover {cover_id}: another CSM after a refusal. */
export const pickCover = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const { cover_id } = read(z.object({ cover_id: z.number({ required_error: "Pick a CSM." }).int().positive() }), req.body);
    const row = await asUser(user.id, async (tx) => {
      const l = await tx.csmLeave.findUnique({ where: { id } });
      if (!l || l.user_id !== user.id) throw new HttpError(404, "Request not found.");
      if (l.status !== "COVER_REFUSED") throw new HttpError(409, "Another CSM can be picked only after a refusal.");
      notOver(l);
      if (l.cover_id === cover_id) throw new HttpError(400, "This CSM refused. Pick another one.");
      await coverOr400(tx, user.id, cover_id, l.from_date, l.to_date);
      return move(tx, id, ["COVER_REFUSED"], { status: "WITH_COVER", cover_id, cover_note: null, accepted_at: null });
    });
    await askCover(row);
    return res.json({ leave: leaveOut(row, user.id) });
  } catch (err) {
    return fail(res, err, "pickCover");
  }
};

/** POST /api/csm-requests/leaves/:id/approve {note?, cover_id?}: the leave starts, and both day sheets get the calls. */
export const approveLeave = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const { note, cover_id } = read(noteBody.extend({ cover_id: z.number().int().positive().nullish() }), req.body);
    const row = await asUser(user.id, async (tx) => {
      const l = await tx.csmLeave.findUnique({ where: { id }, include: leaveInclude });
      if (!l) throw new HttpError(404, "Request not found.");
      if (l.user_id === user.id) throw new HttpError(403, "Someone else must decide your own leave.");
      notOver(l);
      if (l.status === "WITH_COVER" && !l.urgent) throw new HttpError(409, `${l.cover?.name ?? "The other CSM"} has not answered yet.`);
      if (l.status === "COVER_REFUSED" && (!cover_id || cover_id === l.cover_id)) throw new HttpError(400, "Pick a CSM to cover the work.");
      const chosen = cover_id ?? l.cover_id;
      if (!chosen) throw new HttpError(400, "Pick a CSM to cover the work.");
      const cover = await coverOr400(tx, l.user_id, chosen, l.from_date, l.to_date);
      const done = await move(tx, id, ["WITH_COVER", "COVER_REFUSED", "WITH_ADMIN"], {
        status: "APPROVED", cover_id: cover.id, decided_by: user.id, decided_at: new Date(), decision_note: note || null,
        ...(cover.id === l.cover_id ? {} : { accepted_at: null, cover_note: null }),
      });
      await addLeaveCalls(tx, done, done.user, cover);
      return done;
    });
    const dates = leaveDates(row);
    await Promise.all([
      notifyUser(row.user_id, `Leave approved: ${dates}`, `${row.cover!.name} covers your work. Call them at 6 pm the evening before and explain it.${note ? ` Note: ${sentence(note)}` : ""}`, "success", null, `csm-leave/${id}`),
      notifyUser(row.cover_id!, `You cover ${row.user.name}: ${dates}`, `${deciderSays(user)} approved the leave${row.accepted_at ? "" : " and picked you to cover it"}. On those days their clients and orders are open to you. Tell them about the work at 6 pm each day.`, "warning", null, `csm-leave/${id}`),
    ]).catch(quiet("notify"));
    return res.json({ leave: leaveOut(row, user.id) });
  } catch (err) {
    return fail(res, err, "approveLeave");
  }
};

/** POST /api/csm-requests/leaves/:id/reject {note} */
export const rejectLeave = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const note = read(noteBody, req.body).note || "";
    if (note.length < 3) throw new HttpError(400, "Say why you are rejecting it.");
    const { row, back } = await asUser(user.id, async (tx) => {
      const l = await tx.csmLeave.findUnique({ where: { id } });
      if (!l) throw new HttpError(404, "Request not found.");
      if (l.user_id === user.id) throw new HttpError(403, "Someone else must decide your own leave.");
      const row = await move(tx, id, ["WITH_COVER", "COVER_REFUSED", "WITH_ADMIN"], { status: "REJECTED", decided_by: user.id, decided_at: new Date(), decision_note: note });
      const back = sendsBack(req) ? await recordReturn(tx, { source: "csm_leave", ref_id: id, note, returned_by: user.id, user_id: l.user_id }) : null;
      return { row, back };
    });
    if (back) {
      await tellSentBack(back, user, `leave on ${leaveDates(row)}`);
      if (row.accepted_at && row.cover_id) await notifyUser(row.cover_id, `Leave sent back: ${row.user.name}`, `Their leave on ${leaveDates(row)} must be corrected. You will be asked again if they still need you to cover it.`, "info", null, `csm-leave/${id}`).catch(quiet("notify"));
      return res.json({ leave: leaveOut(row, user.id) });
    }
    await notifyUser(row.user_id, `Leave rejected: ${leaveDates(row)}`, `${deciderSays(user)} rejected it. ${sentence(note)}`, "warning", null, `csm-leave/${id}`).catch(quiet("notify"));
    if (row.accepted_at && row.cover_id) await notifyUser(row.cover_id, `No cover needed: ${row.user.name}`, `Their leave on ${leaveDates(row)} was not approved.`, "info", null, `csm-leave/${id}`).catch(quiet("notify"));
    return res.json({ leave: leaveOut(row, user.id) });
  } catch (err) {
    return fail(res, err, "rejectLeave");
  }
};

/**
 * POST /api/csm-requests/leaves/:id/cancel: by the CSM or the Admin. A leave already begun ends
 * yesterday instead, so the days taken stay leave and the cover's access stops now.
 */
export const cancelLeave = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const { row, was } = await asUser(user.id, async (tx) => {
      const l = await tx.csmLeave.findUnique({ where: { id } });
      if (!l || (user.role === "CSM" && l.user_id !== user.id)) throw new HttpError(404, "Request not found.");
      notOver(l);
      const today = todayIST();
      const begun = l.status === "APPROVED" && dayKey(l.from_date) < today;
      const next = await move(tx, id, ["WITH_COVER", "COVER_REFUSED", "WITH_ADMIN", "APPROVED"], begun ? { to_date: parseDay(addDays(today, -1)) } : { status: "CANCELLED", cancelled_at: new Date() });
      if (l.status === "APPROVED") await dropLeaveCalls(tx, id);
      return { row: next, was: l };
    });
    const others = [row.user_id, was.status === "COVER_REFUSED" ? null : row.cover_id].filter((x): x is number => x != null && x !== user.id);
    const title = row.status === "APPROVED" ? `Leave ended early: ${row.user.name}` : `Leave cancelled: ${row.user.name}`;
    await Promise.all([
      ...others.map((to) => notifyUser(to, title, `${leaveDates(was)}. ${to === row.cover_id ? "You no longer cover their work." : `${user.name} cancelled it.`}`, "info", null, `csm-leave/${id}`)),
      ...(was.status === "APPROVED" && user.role === "CSM" ? [notifyRole("ADMIN", title, `${leaveDates(was)}. ${user.name} is back at work.`, "info", null, "csm-attendance")] : []),
    ]).catch(quiet("notify"));
    return res.json({ leave: leaveOut(row, user.id) });
  } catch (err) {
    return fail(res, err, "cancelLeave");
  }
};

/** GET /api/csm-requests/covering: whose work the signed-in CSM covers today. */
export const covering = async (req: Request, res: Response) => {
  try {
    return res.json({ covering: req.user!.role === "CSM" ? await coveredBy(req.user!.id) : [] });
  } catch (err) {
    return fail(res, err, "covering");
  }
};

/* ------------------------------------------------------------------ attendance, for the Admin */

/** GET /api/csm-requests/attendance?month= */
export const csmAttendance = async (req: Request, res: Response) => {
  try {
    await closeMissedLogouts();
    const { month, from, to } = monthRange(req.query.month);
    const [people, missed, office] = await Promise.all([
      csmDays(from, to),
      prisma.attendance.findMany({ where: { kind: "DUTY", status: "NO_LOGOUT", user: CSM_STAFF }, orderBy: { in_at: "asc" }, take: 200, select: { id: true, day: true, in_at: true, in_address: true, user: person } }),
      prisma.branch.findMany({ where: { is_active: true, OR: [{ office_lat: null }, { office_lng: null }] }, select: { name: true } }),
    ]);
    return res.json({
      month,
      today: todayIST(),
      daily_login: csmDailyLogin(),
      people: people.map((p) => ({ ...csmTotals(p), calendar: p.days })),
      missed: missed.map((m) => ({ ...m, day: dayKey(m.day) })),
      /** Branches with no office location, where "Away from office" cannot be told. */
      no_office: office.map((b) => b.name),
    });
  } catch (err) {
    return fail(res, err, "csmAttendance");
  }
};
