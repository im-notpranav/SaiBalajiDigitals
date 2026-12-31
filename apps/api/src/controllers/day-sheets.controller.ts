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
import { addMonthlyJobs, ageingDays, DAY_MS, dayWindow, istDay, monthlyNext, onSheet, SHEET_KINDS, sheetRows, withoutLeaveNote } from "../services/day-sheet";

/**
 * Day sheets and the Operation Manager's pending board.
 *
 * Day sheet (owner, 2026-12-25): one person's day, for every employee. The system lists the work
 * given to them that day and what is still unfinished from before (services/day-sheet.ts); they
 * write a remark beside each and add manual jobs, which alone are completed here and may carry a
 * reminder. Admin, Operations Head and the Production Manager read anyone's sheet; others only
 * their own. Everyone writes only on their own.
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

/** GET /api/day-sheets?user=&day=YYYY-MM-DD */
export const getDaySheet = async (req: Request, res: Response) => {
  const me = req.user!;
  const w = dayWindow(dayParam(req.query.day));
  const asked = Number(req.query.user);
  const userId = Number.isInteger(asked) && asked > 0 ? asked : me.id;
  if (userId !== me.id && !VIEW_ALL.has(me.role)) return res.status(403).json({ message: "You can see only your own day sheet." });
  try {
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, role: true, extra_roles: true } });
    if (!person || person.role === "CLIENT") return res.status(404).json({ message: "No such person." });
    const [work, manual, remarks, monthly] = await Promise.all([
      sheetRows(userId, rolesOf(person), w),
      prisma.daySheetEntry.findMany({
        where: { user_id: userId, day: { lte: w.date }, OR: [{ day: w.date }, { completed_at: null }, { completed_at: { gte: w.start } }] },
        orderBy: [{ day: "asc" }, { created_at: "asc" }],
      }),
      prisma.daySheetRemark.findMany({ where: { user_id: userId }, select: { kind: true, ref_id: true, remark: true } }),
      prisma.monthlyJob.findMany({ where: { user_id: userId }, orderBy: { id: "asc" } }),
    ]);
    const orderIds = [...new Set([...manual, ...monthly].map((e) => e.order_id).filter((id): id is number => id != null))];
    const orderNos = new Map((orderIds.length ? await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, order_no: true } }) : []).map((o) => [o.id, o.order_no]));
    const said = new Map(remarks.map((r) => [`${r.kind}/${r.ref_id}`, r.remark]));
    const { extra_roles: _roles, ...who } = person;
    return res.json({
      day: w.day,
      person: who,
      rows: work.map((r) => ({ ...r, ageing: ageingDays(r.date, r.done_at, w.day), remark: said.get(`${r.kind}/${r.ref_id}`) ?? null })),
      entries: manual
        .filter((e) => onSheet(givenOn(e.day), e.completed_at, w))
        .map((e) => ({ ...e, order_no: e.order_id ? (orderNos.get(e.order_id) ?? null) : null, ageing: ageingDays(givenOn(e.day), e.completed_at, w.day) })),
      monthly: monthly
        .map((m) => ({ ...m, order_no: m.order_id ? (orderNos.get(m.order_id) ?? null) : null, next_day: monthlyNext(m, todayIst()) }))
        .sort((a, b) => a.next_day.localeCompare(b.next_day)),
      can_edit: userId === me.id && !me.view_only,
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

/** POST /api/day-sheets — a manual job on one's own sheet, for today or an earlier day. */
export const addDaySheetEntry = async (req: Request, res: Response) => {
  const parsed = entrySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, remind_at, day: asked, ...d } = parsed.data;
  const day = asked ?? todayIst();
  if (day > todayIst()) return res.status(400).json({ message: "A day sheet is for today or an earlier day." });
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

/** DELETE /api/day-sheets/:id — one's own row. */
export const deleteDaySheetEntry = safely(async (req, res) => {
  const id = dbId(req.params.id);
  if (id === null) return res.status(400).json({ message: "Invalid id" });
  const r = await prisma.daySheetEntry.deleteMany({ where: { id, user_id: req.user!.id } });
  if (r.count === 0) return res.status(404).json({ message: "No row of yours with that id." });
  return res.json({ ok: true });
});

const monthlySchema = entrySchema
  .pick({ client_name: true, area: true, note: true, remarks: true, order_no: true })
  .extend({ starts_on: z.string().refine(isDay, "Pick the first day."), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time as HH:MM") });
const PAST_START = "Pick today or a later day to start from.";

/** POST /api/day-sheets/monthly: work that comes back on one's own sheet every month (owner, 2026-12-26). */
export const addMonthlyJob = async (req: Request, res: Response) => {
  const parsed = monthlySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, starts_on, note, time, ...d } = parsed.data;
  if (starts_on < todayIst()) return res.status(400).json({ message: PAST_START });
  try {
    const order = await namedOrder(order_no);
    if ("message" in order) return res.status(400).json(order);
    const monthly = await prisma.monthlyJob.create({
      data: { user_id: req.user!.id, note, time, starts_on: dayWindow(starts_on).date, client_name: d.client_name || null, area: d.area || null, remarks: d.remarks || null, order_id: order.id },
    });
    await addMonthlyJobs(new Date(), { id: monthly.id, silent: true });
    return res.status(201).json({ monthly });
  } catch (err) {
    console.error("addMonthlyJob", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** PATCH /api/day-sheets/monthly/:id: from the next month's job on; a job already on the sheet stays as it is. */
export const updateMonthlyJob = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const parsed = monthlySchema.partial().safeParse(req.body);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid input" });
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { order_no, starts_on, ...d } = parsed.data;
  if (starts_on && starts_on < todayIst()) return res.status(400).json({ message: PAST_START });
  try {
    const order = order_no === undefined ? undefined : await namedOrder(order_no);
    if (order && "message" in order) return res.status(400).json(order);
    const r = await prisma.monthlyJob.updateMany({
      where: { id, user_id: req.user!.id },
      data: { ...d, ...(order ? { order_id: order.id } : {}), ...(starts_on ? { starts_on: dayWindow(starts_on).date } : {}) },
    });
    if (r.count === 0) return res.status(404).json({ message: "No monthly work of yours with that id." });
    await addMonthlyJobs(new Date(), { id, silent: true });
    return res.json({ monthly: await prisma.monthlyJob.findUnique({ where: { id } }) });
  } catch (err) {
    console.error("updateMonthlyJob", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** DELETE /api/day-sheets/monthly/:id: stops it. What is already on the sheet stays. */
export const deleteMonthlyJob = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
  try {
    const r = await prisma.monthlyJob.deleteMany({ where: { id, user_id: req.user!.id } });
    if (r.count === 0) return res.status(404).json({ message: "No monthly work of yours with that id." });
    return res.json({ ok: true });
  } catch (err) {
    console.error("deleteMonthlyJob", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const remarkSchema = z.object({ kind: z.enum(SHEET_KINDS), ref_id: z.number().int().positive(), remark: z.string().trim().max(1000) });

/** PUT /api/day-sheets/remark — one's own remark beside a listed row; blank clears it. */
export const setDaySheetRemark = async (req: Request, res: Response) => {
  const parsed = remarkSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { remark, ...row } = parsed.data;
  const key = { user_id: req.user!.id, ...row };
  try {
    if (!remark) await prisma.daySheetRemark.deleteMany({ where: key });
    else await prisma.daySheetRemark.upsert({ where: { user_id_kind_ref_id: key }, create: { ...key, remark }, update: { remark } });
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
    const [people, counts] = await Promise.all([
      prisma.user.findMany({
        where: { role: { not: "CLIENT" }, is_active: true, deleted_at: null },
        select: { id: true, name: true, role: true },
        orderBy: [{ role: "asc" }, { name: "asc" }],
      }),
      prisma.daySheetEntry.groupBy({ by: ["user_id"], where: { day: w.date }, _count: { _all: true } }),
    ]);
    const n = new Map(counts.map((c) => [c.user_id, c._count._all]));
    return res.json({ day: w.day, people: people.map((p) => ({ ...p, entries: n.get(p.id) ?? 0 })) });
  } catch (err) {
    console.error("daySheetPeople", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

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
