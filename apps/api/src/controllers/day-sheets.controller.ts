import { Role } from "@prisma/client";
import { acrossBranches, currentBranch, inBranch, workersOf } from "../utils/branch-scope";
import { isTheirs } from "../utils/csm-cover";
import { localityOf } from "../utils/base-city";
import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { safely } from "../middlewares/errors";
import { dbId } from "../utils/db-id";
import { computeTotals } from "../utils/order-totals";
import { OPEN_STATUSES } from "../utils/order-status";
import { awaitsDirectInstall } from "../utils/order-stage";
import { givenLines, type GivenLine } from "../utils/given-lines";
import { rolesOf } from "../utils/roles";
import { addMonthlyJobs, ageingDays, DAILY_COPY, DAY_MS, dayWindow, GIVEN_MARK, holidaysFrom, istDay, monthlyNext, onSheet, REPEAT_MARK, putBack, repeatText, SHEET_KINDS, sheetRows, takeOff, takenOff, withoutLeaveNote } from "../services/day-sheet";
import { GiveError, givenBatches, givesTo, giveJob, NO_SHEET, receivers, withdrawBatch } from "../services/day-sheet-given";

/**
 * Day sheets and the Operation Manager's pending board.
 *
 * Day sheet (owner, 2026-12-25): one person's day, for every employee. The system lists the work
 * given to them that day and what is still unfinished from before (services/day-sheet.ts); they
 * write a remark beside each and add manual jobs, which may carry a reminder or repeat. Admin,
 * Operations Head and the Production Manager read anyone's sheet, a Branch Manager those of the
 * branch, and others only their own. Everyone writes only on their own.
 *
 * Only manual jobs are completed or deleted (owner, 2027-01-02): an order, bill or payment leaves the
 * sheet by itself once it is done. The Admin and the Accountant may give a job to several people
 * (services/day-sheet-given.ts); they complete or delete it, and change nothing else in it.
 *
 * Pending board: open orders grouped by CSM and Hyderabad / Non-local, aged from the order
 * date: 0–5 days green, 6–10 orange, 11+ red, oldest first.
 */

const todayIst = () => istDay(new Date());
const VIEW_ALL = new Set(["ADMIN", "OPERATION_MANAGER"]);
export const ACTIVITIES = ["Follow-up", "Visit", "Call", "Meeting", "Note", "Other"] as const;

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const dayParam = (v: unknown) => (typeof v === "string" && isDay(v) ? v : todayIst());
/** A manual job's day is a plain date; its IST midnight counts on the same calendar as the rest. */
const givenOn = (day: Date) => dayWindow(day.toISOString().slice(0, 10)).start;

/**
 * Whose sheets an overseer of one branch may open (owner, 2027-01-02): those who work there. Head
 * office people can be named in a branch, but their day is not the Branch Manager's to read.
 */
const branchPeople = (me: NonNullable<Request["user"]>) => (me.overseer && me.branch_id !== null ? workersOf(me.branch_id) : {});

/** GET /api/day-sheets?user=&day=YYYY-MM-DD */
export const getDaySheet = async (req: Request, res: Response) => {
  const me = req.user!;
  const w = dayWindow(dayParam(req.query.day));
  const asked = Number(req.query.user);
  const userId = Number.isInteger(asked) && asked > 0 ? asked : me.id;
  if (userId !== me.id && !VIEW_ALL.has(me.role)) return res.status(403).json({ message: "You can see only your own day sheet." });
  try {
    const person = await prisma.user.findFirst({
      where: { AND: [{ id: userId }, branchPeople(me)] },
      select: { id: true, name: true, role: true, extra_roles: true, whatsapp_group_link: true, whatsapp_group_name: true },
    });
    if (!person || person.role === "CLIENT") return res.status(404).json({ message: "No such person." });
    const today = todayIst();
    const [work, [manual, ahead, remarks, monthly, holidays]] = await Promise.all([
      sheetRows(userId, rolesOf(person), w),
      // The person was found in this branch, and what they wrote is theirs in every one: an Admin who
      // looks at one branch keeps their own jobs.
      acrossBranches(() =>
        Promise.all([
          prisma.daySheetEntry.findMany({
            where: {
              user_id: userId,
              day: { lte: w.date },
              OR: [{ day: w.date }, { completed_at: null }, { completed_at: { gte: w.start } }],
              // A daily job not done stays on its own day; the next day has its own copy.
              NOT: { activity: DAILY_COPY, day: { lt: w.date }, completed_at: null },
            },
            include: { giver: { select: { name: true } } },
            orderBy: [{ day: "asc" }, { created_at: "asc" }],
          }),
          // Jobs of a later date, so that one given or planned ahead can be found before its day.
          w.day === today ? prisma.daySheetEntry.findMany({ where: { user_id: userId, day: { gt: w.date }, completed_at: null }, include: { giver: { select: { name: true } } }, orderBy: [{ day: "asc" }, { id: "asc" }] }) : [],
          prisma.daySheetRemark.findMany({ where: { user_id: userId }, select: { kind: true, ref_id: true, remark: true, hidden_at: true } }),
          prisma.monthlyJob.findMany({ where: { user_id: userId }, include: { giver: { select: { name: true } } }, orderBy: { id: "asc" } }),
          holidaysFrom(today),
        ]),
      ),
    ]);
    const orderIds = [...new Set([...manual, ...ahead, ...monthly].map((e) => e.order_id).filter((id): id is number => id != null))];
    const orderNos = new Map((orderIds.length ? await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, order_no: true } }) : []).map((o) => [o.id, o.order_no]));
    const said = new Map(remarks.map((r) => [`${r.kind}/${r.ref_id}`, r]));
    const off = (kind: string, id: number) => said.get(`${kind}/${id}`)?.hidden_at ?? null;
    const { extra_roles: _roles, whatsapp_group_link, whatsapp_group_name, ...who } = person;
    const rows = work.map((r) => ({ ...r, ageing: ageingDays(r.date, r.done_at, w.day), remark: said.get(`${r.kind}/${r.ref_id}`)?.remark || null }));
    const shown = ({ giver, ...e }: (typeof manual)[number]) => ({
      ...e,
      given_by_name: giver?.name ?? null,
      /** What they wrote themself on a job someone gave; `remarks` there is the giver's. */
      my_remark: (e.batch && said.get(`${GIVEN_MARK}/${e.id}`)?.remark) || null,
      order_no: e.order_id ? (orderNos.get(e.order_id) ?? null) : null,
      ageing: ageingDays(givenOn(e.day), e.completed_at, w.day),
    });
    const entries = manual.filter((e) => onSheet(givenOn(e.day), e.completed_at, w));
    const mine = userId === me.id && !me.view_only;
    // The picture of a sheet goes to its person's group: one's own, and the Admin may send anyone's (owner, 2027-01-02).
    const can_share = mine || (me.role === "ADMIN" && !me.view_only);
    return res.json({
      day: w.day,
      person: who,
      rows,
      entries: entries.filter((e) => !off(GIVEN_MARK, e.id)).map(shown),
      /** Custom jobs of a later date; on today's sheet alone. */
      coming: ahead.filter((e) => !off(GIVEN_MARK, e.id)).map(shown),
      /** Custom jobs taken off the sheet that day or since, which may be put back. */
      deleted: [...entries, ...ahead].filter((e) => (off(GIVEN_MARK, e.id)?.getTime() ?? 0) >= w.start.getTime()).map(shown),
      monthly: monthly
        .filter((m) => !off(REPEAT_MARK, m.id))
        .map(({ giver, ...m }) => ({
          ...m,
          given_by_name: giver?.name ?? null,
          order_no: m.order_id ? (orderNos.get(m.order_id) ?? null) : null,
          next_day: monthlyNext(m, today, holidays),
          repeat_text: repeatText(m),
        }))
        .sort((a, b) => a.next_day.localeCompare(b.next_day)),
      can_edit: mine,
      can_share,
      group: can_share ? { link: whatsapp_group_link, name: whatsapp_group_name } : null,
    });
  } catch (err) {
    console.error("getDaySheet", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const entrySchema = z.object({
  day: z.string().refine(isDay, "Pick a day.").optional(),
  activity: z.enum(ACTIVITIES).default("Note"),
  client_name: z.string().trim().max(200).optional().nullable(),
  area: z.string().trim().max(200).optional().nullable(),
  note: z.string().trim().min(1, "Write the work details.").max(2000),
  remarks: z.string().trim().max(1000).optional().nullable(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time as HH:MM").optional().nullable(),
  /** The order the job is about, by its number. */
  order_no: z.string().trim().max(60).optional().nullable(),
  remind_at: z.string().datetime({ offset: true, message: "Pick the reminder's date and time." }).optional().nullable(),
});

/** The order a manual job names, or the reason it cannot be used. */
async function namedOrder(orderNo: string | null | undefined): Promise<{ id: number | null } | { message: string }> {
  if (!orderNo) return { id: null };
  const o = await prisma.order.findFirst({ where: { order_no: { equals: orderNo, mode: "insensitive" } }, select: { id: true } });
  return o ?? { message: `There is no order ${orderNo}. Check the number or leave it blank.` };
}

const reminderIsPast = (at: string | null | undefined) => !!at && new Date(at).getTime() <= Date.now();
const PAST_REMINDER = "Set the reminder to a later time.";

/** A job may be planned this far ahead; more is a slip of the year. */
const DAYS_AHEAD = 366;

/** POST /api/day-sheets — a manual job on one's own sheet, for any day up to a year ahead. */
export const addDaySheetEntry = async (req: Request, res: Response) => {
  const parsed = entrySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, remind_at, day: asked, ...d } = parsed.data;
  const day = asked ?? todayIst();
  if (Date.parse(day) - Date.parse(todayIst()) > DAYS_AHEAD * DAY_MS) return res.status(400).json({ message: "Pick a day within the next year." });
  if (reminderIsPast(remind_at)) return res.status(400).json({ message: PAST_REMINDER });
  try {
    const order = await namedOrder(order_no);
    if ("message" in order) return res.status(400).json(order);
    const entry = await prisma.daySheetEntry.create({
      data: {
        user_id: req.user!.id,
        day: dayWindow(day).date,
        activity: d.activity,
        client_name: d.client_name || null,
        area: d.area || null,
        note: d.note,
        remarks: d.remarks || null,
        time: d.time || null,
        order_id: order.id,
        remind_at: remind_at ? new Date(remind_at) : null,
      },
    });
    return res.status(201).json({ entry });
  } catch (err) {
    console.error("addDaySheetEntry", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * What a person may change in a job someone gave them: that it is done, and their reminder. `remarks`
 * is the giver's; their own goes to PUT /remark with kind "given".
 */
const OWN_PART = new Set(["completed", "remind_at"]);
const GIVEN_JOB = "This job was given to you, so its details stay as they are. You can complete it, delete it or write a remark.";

const entryEdit = entrySchema.omit({ day: true, activity: true }).extend({ activity: z.enum(ACTIVITIES), completed: z.boolean() }).partial();

/** PATCH /api/day-sheets/:id — one's own manual job: its details, its reminder, or completing it. */
export const updateDaySheetEntry = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const parsed = entryEdit.safeParse(req.body);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid input" });
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, remind_at, completed, ...d } = parsed.data;
  if (reminderIsPast(remind_at)) return res.status(400).json({ message: PAST_REMINDER });
  try {
    const order = order_no === undefined ? undefined : await namedOrder(order_no);
    if (order && "message" in order) return res.status(400).json(order);
    if (Object.keys(parsed.data).some((k) => !OWN_PART.has(k)) && (await prisma.daySheetEntry.count({ where: { id, user_id: req.user!.id, batch: { not: null } } })))
      return res.status(403).json({ message: GIVEN_JOB });
    const r = await prisma.daySheetEntry.updateMany({
      where: { id, user_id: req.user!.id },
      data: {
        ...d,
        ...(order ? { order_id: order.id } : {}),
        // A new time reminds again.
        ...(remind_at !== undefined ? { remind_at: remind_at ? new Date(remind_at) : null, reminded_at: null } : {}),
        ...(completed !== undefined ? { completed_at: completed ? new Date() : null } : {}),
      },
    });
    if (r.count === 0) return res.status(404).json({ message: "No row of yours with that id." });
    return res.json({ entry: await prisma.daySheetEntry.findUnique({ where: { id } }) });
  } catch (err) {
    console.error("updateDaySheetEntry", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * DELETE /api/day-sheets/:id — one's own custom job. With ?later=1, a repeating job also stops, and its
 * unfinished copies from that day on go too. Nothing is removed from the database, only marked as
 * taken off: so it can be put back, and whoever gave it still sees what became of it. The answer
 * says what went, for PUT /put-back.
 */
export const deleteDaySheetEntry = safely(async (req, res) => {
  const id = dbId(req.params.id);
  if (id === null) return res.status(400).json({ message: "Invalid id" });
  const user_id = req.user!.id;
  const entry = await prisma.daySheetEntry.findFirst({ where: { id, user_id }, select: { monthly_id: true, day: true } });
  if (!entry) return res.status(404).json({ message: "No row of yours with that id." });
  const repeating = req.query.later === "1" ? entry.monthly_id : null;
  const entries = await prisma.$transaction(async (tx) => {
    const gone = repeating === null ? [] : await tx.daySheetEntry.findMany({ where: { user_id, monthly_id: repeating, day: { gte: entry.day }, completed_at: null, id: { not: id } }, select: { id: true } });
    const ids = [id, ...gone.map((e) => e.id)];
    await takeOff(tx, user_id, GIVEN_MARK, ids);
    if (repeating !== null) await takeOff(tx, user_id, REPEAT_MARK, [repeating]);
    return ids;
  });
  return res.json({ ok: true, gone: { entries, repeating } });
});

const putBackSchema = z.object({ entries: z.array(z.number().int().positive()).min(1).max(1000), repeating: z.number().int().positive().nullable().default(null) });

/** PUT /api/day-sheets/put-back — takes a deletion back (owner, 2027-01-02). The marks are the person's own, so nobody else's job is reached. */
export const putBackDaySheetEntry = safely(async (req, res) => {
  const parsed = putBackSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  await putBack(req.user!.id, parsed.data.entries, parsed.data.repeating);
  return res.json({ ok: true });
});

const repeatFields = {
  repeat: z.enum(["DAILY", "WEEKLY", "MONTHLY", "CUSTOM"]),
  /** 0 for Sunday to 6 for Saturday. */
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
  every_days: z.number({ message: "Write after how many days it comes back." }).int("Write a whole number of days.").min(2, "Every 2 days or more. For each day, pick Daily.").max(365, "Up to every 365 days.").nullable(),
};
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time as HH:MM");
type Repeat = { repeat: "DAILY" | "WEEKLY" | "MONTHLY" | "CUSTOM"; weekdays: number[]; every_days: number | null };

/** How a job repeats, holding only what its kind uses; or what is missing. */
function repeatOf(r: Repeat): Repeat | { message: string } {
  const weekdays = r.repeat === "WEEKLY" ? [...new Set(r.weekdays)].sort((a, b) => a - b) : [];
  if (r.repeat === "WEEKLY" && !weekdays.length) return { message: "Pick at least one day of the week." };
  if (r.repeat === "CUSTOM" && !r.every_days) return { message: "Write after how many days it comes back." };
  return { repeat: r.repeat, weekdays, every_days: r.repeat === "CUSTOM" ? r.every_days : null };
}

const monthlySchema = entrySchema
  .pick({ client_name: true, area: true, note: true, remarks: true, order_no: true })
  .extend({ starts_on: z.string().refine(isDay, "Pick the first day."), time: clock, ...repeatFields });
/** Monthly when nothing is said, as every one was before 2027-01-01. */
const monthlyNew = monthlySchema.extend({ repeat: repeatFields.repeat.default("MONTHLY"), weekdays: repeatFields.weekdays.default([]), every_days: repeatFields.every_days.default(null) });
const PAST_START = "Pick today or a later day to start from.";
const NO_JOB = "No repeating job of yours with that id.";

/** POST /api/day-sheets/monthly: a job that comes back on one's own sheet (owner, 2026-12-26 and 2027-01-01). */
export const addMonthlyJob = async (req: Request, res: Response) => {
  const parsed = monthlyNew.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, starts_on, note, time, repeat, weekdays, every_days, ...d } = parsed.data;
  if (starts_on < todayIst()) return res.status(400).json({ message: PAST_START });
  const how = repeatOf({ repeat, weekdays, every_days });
  if ("message" in how) return res.status(400).json(how);
  try {
    const order = await namedOrder(order_no);
    if ("message" in order) return res.status(400).json(order);
    const monthly = await prisma.monthlyJob.create({
      data: { user_id: req.user!.id, note, time, ...how, starts_on: dayWindow(starts_on).date, client_name: d.client_name || null, area: d.area || null, remarks: d.remarks || null, order_id: order.id },
    });
    await addMonthlyJobs(new Date(), { id: monthly.id, silent: true });
    return res.status(201).json({ monthly });
  } catch (err) {
    console.error("addMonthlyJob", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** PATCH /api/day-sheets/monthly/:id: from its next day on; a copy already on the sheet stays as it is. */
export const updateMonthlyJob = async (req: Request, res: Response) => {
  const id = dbId(req.params.id);
  const parsed = monthlySchema.partial().safeParse(req.body);
  if (id === null) return res.status(400).json({ message: "Invalid input" });
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, starts_on, repeat, weekdays, every_days, ...d } = parsed.data;
  if (starts_on && starts_on < todayIst()) return res.status(400).json({ message: PAST_START });
  try {
    const now = await prisma.monthlyJob.findFirst({ where: { id, user_id: req.user!.id } });
    if (!now || (await takenOff(REPEAT_MARK, [id])).has(id)) return res.status(404).json({ message: NO_JOB });
    if (now.batch) return res.status(403).json({ message: GIVEN_JOB });
    const how = repeatOf({ repeat: repeat ?? now.repeat, weekdays: weekdays ?? now.weekdays, every_days: every_days === undefined ? now.every_days : every_days });
    if ("message" in how) return res.status(400).json(how);
    const order = order_no === undefined ? undefined : await namedOrder(order_no);
    if (order && "message" in order) return res.status(400).json(order);
    // Repeating in a new way counts from today: a day it would have come on before is not added now.
    if (how.repeat !== now.repeat || how.every_days !== now.every_days || how.weekdays.join() !== now.weekdays.join()) {
      const yesterday = new Date(dayWindow(todayIst()).date.getTime() - DAY_MS);
      await prisma.monthlyJob.updateMany({ where: { id, user_id: req.user!.id, OR: [{ last_day: null }, { last_day: { lt: yesterday } }] }, data: { last_day: yesterday } });
    }
    const r = await prisma.monthlyJob.updateMany({
      where: { id, user_id: req.user!.id },
      data: { ...d, ...how, ...(order ? { order_id: order.id } : {}), ...(starts_on ? { starts_on: dayWindow(starts_on).date } : {}) },
    });
    if (r.count === 0) return res.status(404).json({ message: NO_JOB });
    await addMonthlyJobs(new Date(), { id, silent: true });
    return res.json({ monthly: await prisma.monthlyJob.findUnique({ where: { id } }) });
  } catch (err) {
    console.error("updateMonthlyJob", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** DELETE /api/day-sheets/monthly/:id: stops it. What is already on the sheet stays. */
export const deleteMonthlyJob = safely(async (req, res) => {
  const id = dbId(req.params.id);
  if (id === null) return res.status(400).json({ message: "Invalid id" });
  const user_id = req.user!.id;
  const r = await prisma.monthlyJob.deleteMany({ where: { id, user_id, batch: null } });
  if (r.count) return res.json({ ok: true });
  // One the Admin gave is marked, so the Admin sees who stopped it.
  if (!(await prisma.monthlyJob.count({ where: { id, user_id } }))) return res.status(404).json({ message: NO_JOB });
  await prisma.$transaction((tx) => takeOff(tx, user_id, REPEAT_MARK, [id]));
  return res.json({ ok: true });
});

const remarkSchema = z.object({ kind: z.enum([...SHEET_KINDS, GIVEN_MARK]), ref_id: z.number().int().positive(), remark: z.string().trim().max(1000) });

/** PUT /api/day-sheets/remark — one's own remark beside a listed row, or on a job someone gave; blank clears it and leaves a mark. */
export const setDaySheetRemark = async (req: Request, res: Response) => {
  const parsed = remarkSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { remark, ...row } = parsed.data;
  const key = { user_id: req.user!.id, ...row };
  try {
    if (row.kind === GIVEN_MARK && !(await prisma.daySheetEntry.count({ where: { id: row.ref_id, user_id: key.user_id, batch: { not: null } } })))
      return res.status(404).json({ message: "No row of yours with that id." });
    if (remark) await prisma.daySheetRemark.upsert({ where: { user_id_kind_ref_id: key }, create: { ...key, remark }, update: { remark } });
    else {
      await prisma.daySheetRemark.updateMany({ where: key, data: { remark } });
      await prisma.daySheetRemark.deleteMany({ where: { ...key, remark: "", done_at: null, hidden_at: null } });
    }
    return res.json({ remark: remark || null });
  } catch (err) {
    console.error("setDaySheetRemark", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const workSchema = z.object({ work_details: z.string().trim().max(2000) });

/** PUT /api/day-sheets/orders/:id/work — the work details of an order, written by its CSM. */
export const setOrderWorkDetails = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const parsed = workSchema.safeParse(req.body);
  if (!Number.isInteger(id) || !parsed.success) return res.status(400).json({ message: parsed.error?.issues[0]?.message ?? "Invalid input" });
  const me = req.user!;
  try {
    const order = await prisma.order.findUnique({ where: { id }, select: { created_by: true } });
    if (!order) return res.status(404).json({ message: "Order not found." });
    if (me.role !== "ADMIN" && !isTheirs(order.created_by, me.id)) return res.status(403).json({ message: "Only the order's CSM writes its work details." });
    const work_details = withoutLeaveNote(parsed.data.work_details);
    await prisma.order.update({ where: { id }, data: { work_details } });
    return res.json({ work_details });
  } catch (err) {
    console.error("setOrderWorkDetails", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/day-sheets/people — every employee, whose sheets the Admin can open, with their manual jobs that day. */
export const daySheetPeople = async (req: Request, res: Response) => {
  const w = dayWindow(dayParam(req.query.day));
  try {
    const [people, jobs] = await Promise.all([
      prisma.user.findMany({
        where: { AND: [{ role: { notIn: NO_SHEET }, is_active: true, deleted_at: null }, branchPeople(req.user!)] },
        select: { id: true, name: true, role: true },
        orderBy: [{ role: "asc" }, { name: "asc" }],
      }),
      prisma.daySheetEntry.findMany({ where: { day: w.date }, select: { id: true, user_id: true } }),
    ]);
    const off = await takenOff(GIVEN_MARK, jobs.map((j) => j.id));
    const n = new Map<number, number>();
    for (const j of jobs) if (!off.has(j.id)) n.set(j.user_id, (n.get(j.user_id) ?? 0) + 1);
    return res.json({ day: w.day, people: people.map((p) => ({ ...p, entries: n.get(p.id) ?? 0 })) });
  } catch (err) {
    console.error("daySheetPeople", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// ---------------------------------------------------------------------------------------
// Jobs the Admin and the Accountant give (owner, 2027-01-01 and 2027-01-02)
// ---------------------------------------------------------------------------------------

/**
 * The branch head office works in, or null for all. The top bar's pick does not narrow a change by
 * itself (auth.middleware.ts), and here it decides who is given the job or has it taken back.
 */
async function branchAtWork(req: Request): Promise<number | null> {
  const id = dbId(req.headers["x-branch"]);
  return id === null ? null : ((await prisma.branch.findUnique({ where: { id }, select: { id: true } }))?.id ?? null);
}

/** Who gave it, when only that person's own are theirs to see and take back; null for the Admin, who has them all. */
const giverOf = (me: NonNullable<Request["user"]>) => (me.role === "ADMIN" ? null : me.id);

/** GET /api/day-sheets/receivers — whom the signed-in person may give a job, in the branch picked at the top. */
export const jobReceivers = safely(async (req, res) => {
  const people = await prisma.user.findMany({
    where: receivers(currentBranch(), givesTo(req.user!.role)),
    select: { id: true, name: true, role: true, extra_roles: true },
    orderBy: [{ role: "asc" }, { name: "asc" }],
  });
  return res.json({ people: people.map(({ extra_roles, ...p }) => ({ ...p, roles: rolesOf({ role: p.role, extra_roles }) })) });
});

const giveSchema = entrySchema
  .pick({ client_name: true, area: true, note: true, remarks: true, order_no: true, remind_at: true })
  .extend({
    user_ids: z.array(z.number().int().positive()).max(1000).default([]),
    roles: z.array(z.nativeEnum(Role)).max(20).default([]),
    day: z.string().refine(isDay, "Pick a day."),
    ...repeatFields,
    repeat: repeatFields.repeat.nullable().default(null),
    weekdays: repeatFields.weekdays.default([]),
    every_days: repeatFields.every_days.default(null),
    /** When the reminder of a repeating job goes out. */
    time: clock.default("09:00"),
  });

/** POST /api/day-sheets/given — adds a job to the sheets of several people or of whole roles. */
export const addGivenJob = safely(async (req, res) => {
  const parsed = giveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { user_ids, roles, day, order_no, remind_at, repeat, weekdays, every_days, time, ...d } = parsed.data;
  if (!user_ids.length && !roles.length) return res.status(400).json({ message: "Pick who the job is for." });
  if (day < todayIst()) return res.status(400).json({ message: "Pick today or a later day." });
  if (!repeat && reminderIsPast(remind_at)) return res.status(400).json({ message: PAST_REMINDER });
  const how = repeat ? repeatOf({ repeat, weekdays, every_days }) : null;
  if (how && "message" in how) return res.status(400).json(how);
  const order = await namedOrder(order_no);
  if ("message" in order) return res.status(400).json(order);
  try {
    const given = await giveJob(req.user!, { user_ids, roles }, await branchAtWork(req), {
      note: d.note, client_name: d.client_name || null, area: d.area || null, remarks: d.remarks || null, order_id: order.id,
      day, remind_at: !repeat && remind_at ? new Date(remind_at) : null, repeat: how && { ...how, time },
    });
    return res.status(201).json(given);
  } catch (err) {
    if (err instanceof GiveError) return res.status(err.status).json({ message: err.message });
    throw err;
  }
});

/** GET /api/day-sheets/given — the jobs given (an Accountant's own), and who has done, deleted or still has each. */
export const listGivenJobs = safely(async (req, res) => {
  const batches = await givenBatches(giverOf(req.user!));
  const ids = [...new Set(batches.map((b) => b.order_id).filter((id): id is number => id !== null))];
  const nos = new Map((ids.length ? await prisma.order.findMany({ where: { id: { in: ids } }, select: { id: true, order_no: true } }) : []).map((o) => [o.id, o.order_no]));
  return res.json({ batches: batches.map((b) => ({ ...b, order_no: b.order_id ? (nos.get(b.order_id) ?? null) : null })) });
});

/** DELETE /api/day-sheets/given/:batch — takes it back from everyone who has not finished it; in one branch, from its people. */
export const withdrawGivenJob = safely(async (req, res) => {
  const batch = z.string().uuid().safeParse(req.params.batch);
  if (!batch.success) return res.status(400).json({ message: "Invalid id" });
  const gone = await inBranch(await branchAtWork(req), () => withdrawBatch(batch.data, giverOf(req.user!)), true);
  if (!gone.jobs && !gone.copies) return res.status(404).json({ message: "Nobody has this job to finish any more." });
  return res.json(gone);
});

// ---------------------------------------------------------------------------------------
// Pending board
// ---------------------------------------------------------------------------------------

/** Where an open order is stuck. Same rule as the web app's orderStage (apps/web/src/lib/order-stage.ts). */
export function stageOf(o: {
  status: string;
  items: (GivenLine & { production_completed: boolean; order_store_id: number })[];
  stores: { id: number; no_printing: boolean; installed_at: Date | null }[];
}) {
  if (o.status === "BillingCompleted" || o.status === "Pending") return "payment";
  if (o.status === "Installed") return "billing";
  const assigned = givenLines(o);
  // A direct-install store (no printing) waits on installation, not on production.
  if (assigned.length === 0 && !awaitsDirectInstall(o)) return "unassigned";
  return assigned.every((i) => i.production_completed) ? "installation" : "production";
}

export const ageTone = (days: number) => (days <= 5 ? "green" : days <= 10 ? "orange" : "red");

/** GET /api/dashboard/pending-by-csm */
export const getPendingByCsm = async (req: Request, res: Response) => {
  try {
    const [orders, areas] = await Promise.all([
      prisma.order.findMany({
        where: { status: { in: OPEN_STATUSES }, merged_into_id: null },
        select: {
          id: true,
          order_no: true,
          client_name: true,
          date: true,
          status: true,
          created_by: true,
          branch_id: true,
          creator_name: true,
          stores: { select: { id: true, location: true, no_printing: true, installed_at: true } },
          items: { include: { assignments: { select: { id: true } } } },
          adjustments: { where: { status: "Approved" } },
        },
        orderBy: { date: "asc" },
        take: 5000,
      }),
      prisma.area.findMany({ select: { name: true, base_branch_id: true } }),
    ]);
    const areaOf = new Map(areas.map((a) => [a.name.toLowerCase(), a]));
    const now = Date.now();
    type Row = { id: number; order_no: string; client_name: string; date: string; status: string; stage: string; days: number; tone: string; value?: number; locations: string };
    const groups = new Map<string, { csm_id: number | null; csm: string; local: Row[]; non_local: Row[] }>();
    for (const o of orders) {
      const days = Math.max(0, Math.floor((now - o.date.getTime()) / DAY_MS));
      const locs = [...new Set(o.stores.map((s) => s.location))];
      // An order with any store Out of Base City for its branch counts as Non-local.
      const nonLocal = locs.some((l) => {
        const area = areaOf.get(l.toLowerCase());
        return !!area && localityOf(area, o.branch_id) === "NON_LOCAL";
      });
      const key = String(o.created_by ?? o.creator_name);
      const g = groups.get(key) ?? { csm_id: o.created_by, csm: o.creator_name, local: [], non_local: [] };
      (nonLocal ? g.non_local : g.local).push({
        id: o.id,
        order_no: o.order_no,
        client_name: o.client_name,
        date: o.date.toISOString(),
        status: o.status,
        stage: stageOf(o),
        days,
        tone: ageTone(days),
        value: req.user!.role === "OPERATION_MANAGER" ? undefined : computeTotals(o.items, o.adjustments).total_amount,
        locations: locs.join(", "),
      });
      groups.set(key, g);
    }
    const csms = [...groups.values()]
      .map((g) => {
        const all = [...g.local, ...g.non_local];
        return {
          ...g,
          total: all.length,
          oldest: Math.max(0, ...all.map((r) => r.days)),
          tones: { green: all.filter((r) => r.tone === "green").length, orange: all.filter((r) => r.tone === "orange").length, red: all.filter((r) => r.tone === "red").length },
        };
      })
      .sort((a, b) => b.oldest - a.oldest || b.total - a.total);
    return res.json({ csms, total: orders.length });
  } catch (err) {
    console.error("getPendingByCsm", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
