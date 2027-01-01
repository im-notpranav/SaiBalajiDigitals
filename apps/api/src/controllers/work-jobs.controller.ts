import { missingPhotos, openRetakes } from "../services/client-order";
import { csmFilter } from "../utils/csm-cover";
import { currentBranch } from "../utils/branch-scope";
import { defaultBranchId } from "../utils/branches";
import { localityOf } from "../utils/base-city";
import { cityBranchId } from "../utils/branch-city";
import { passRouteHold } from "../utils/route-hold";
import { withEmpCode } from "../utils/emp-code";
import { isRedoToFit, redoSelect, STORE_LINE } from "../utils/redo";
import { clientsByShortName } from "../utils/client-short-names";
import { Request, Response } from "express";
import type { Prisma, WorkJobStatus } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { csmJobSchema, routePlanSchema, workJobSchema, workJobStatusSchema, myJobStatusSchema, sendBackJobSchema, dayQuery } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { FIELD_ROLES, holdsRole, withAnyRole, fieldPerson, withRole } from "../utils/roles";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { queueWhatsAppAfter } from "../services/whatsapp/outbox";
import {
  EDITABLE_STATUSES,
  MAX_JOB_DAYS,
  STATUS_TRANSITIONS,
  addDays,
  blocksCalendar,
  dayKey,
  daysBetween,
  findConflicts,
  findLeaveClashes,
  gridLabel,
  isCsmsJob,
  isOverlapViolation,
  jobPlace,
  lockPeople,
  lockRows,
  onOrder,
  parseDay,
  todayIST,
} from "../utils/work-allocation";
import { nameKey } from "../utils/master-names";
import { isProduced } from "../utils/tracker-stage";

/**
 * Field work jobs: the Operation Manager's replacement for the old Task Log sheet.
 *
 * A job runs over whole days and carries a team of Pasters, Helpers and Drivers: any number of
 * each, or nobody yet. Its order, location, team and work details may all come later. Nobody may be booked on two overlapping jobs
 * unless the job says "Allow 2nd job" — checked here for a readable answer, and enforced again
 * by an exclusion constraint in the database so two managers saving at once cannot both win.
 */

export class HttpError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

export const jobInclude = {
  order: { select: { id: true, order_no: true, client_name: true, status: true, created_by: true, creator_name: true, _count: { select: { notes: true } } } },
  area: { select: { id: true, name: true, base_branch_id: true } },
  csmUser:{ select: { id: true, name: true } },
  csmCode: { select: { id: true, code: true, kind: true, label: true, user: { select: { id: true, name: true } } } },
  csm2Code: { select: { id: true, code: true, kind: true, label: true, user: { select: { id: true, name: true } } } },
  creator: { select: { id: true, name: true } },
  starter: { select: { id: true, name: true } },
  completer: { select: { id: true, name: true } },
  members: {
    include: { user: { select: { id: true, name: true, phone: true, role: true } } },
    orderBy: [{ slot_role: "asc" as const }, { id: "asc" as const }],
  },
  stores: { include: { orderStore: { select: { id: true, s_no: true, store_name: true, location: true } } } },
} satisfies Prisma.WorkJobInclude;

type JobRow = Prisma.WorkJobGetPayload<{ include: typeof jobInclude }>;

export function serializeJob(job: JobRow) {
  return {
    id: job.id,
    status: job.status,
    /** Set on a custom job: the store or place it is for. It has no order. */
    custom_name: job.custom_name,
    start_date: dayKey(job.start_date),
    end_date: dayKey(job.end_date),
    days: daysBetween(dayKey(job.start_date), dayKey(job.end_date)) + 1,
    work_details: job.work_details,
    locality: job.locality,
    route: job.route,
    extra_tag: job.extra_tag,
    instructions: job.instructions,
    allow_double_booking: job.allow_double_booking,
    /** Route Plan (D19): the plan and this stop's place in the visit order. */
    route_plan_id: job.route_plan_id,
    route_seq: job.route_seq,
    label: gridLabel(job),
    order: job.order ? (({ _count, ...o }) => ({ ...o, notes_count: _count.notes }))(job.order) : null,
    area: job.area && { id: job.area.id, name: job.area.name, locality: localityOf(job.area, job.branch_id) },
    csm: job.csmUser,
    csm_code: job.csmCode,
    csm2_code: job.csm2Code,
    creator: job.creator,
    /** An outside vendor doing the work, who has no login (2026-12-25). */
    sub_vendor: job.sub_vendor_name ? { name: job.sub_vendor_name, phone: job.sub_vendor_phone } : null,
    members: job.members.map((m) => ({ user_id: m.user_id, name: m.user.name, phone: m.user.phone, slot_role: m.slot_role })),
    stores: job.stores.map((s) => s.orderStore).sort((a, b) => a.s_no - b.s_no),
    started_at: job.started_at,
    started_by: job.starter,
    completed_at: job.completed_at,
    completed_by: job.completer,
    completion_note: job.completion_note,
    cancelled_at: job.cancelled_at,
    cancel_reason: job.cancel_reason,
    /** A team member's hold / cancel / reject ask, waiting for the OM. */
    field_flag: job.field_flag,
    field_flag_reason: job.field_flag_reason,
    field_flag_at: job.field_flag_at,
    sent_back_reason: job.sent_back_reason,
    sent_back_at: job.sent_back_at,
    sent_back_count: job.sent_back_count,
    created_at: job.created_at,
    updated_at: job.updated_at,
  };
}

export function sendError(res: Response, err: any) {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.body });
  if (isOverlapViolation(err)) {
    return res.status(409).json({ message: "Someone on this team was just booked on another job for these dates. Reload and try again." });
  }
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
}

export const parseId = (raw: unknown) => {
  const id = parseInt(String(raw), 10);
  if (!Number.isInteger(id)) throw new HttpError(400, "Invalid id");
  return id;
};

export async function withAudit<T>(userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
    return fn(tx);
  });
}

/** A payment request belongs to both a job and its order, so such a job stays on that order. */
async function assertOrderCanChange(tx: Prisma.TransactionClient, jobId: number, from: number | null, to: number | null) {
  if (!from || from === to) return;
  const requests = await tx.paymentRequest.count({ where: { work_job_id: jobId } });
  if (requests) throw new HttpError(400, "This job has payment requests on its order, so it cannot move to another order.");
}

/** Refuses a field job for a cancelled order (owner, 2027-01-01). The lock waits for a cancel already running. */
async function assertNotCancelled(tx: Prisma.TransactionClient, orderId: number | null) {
  if (!orderId) return;
  const [row] = await tx.$queryRaw<{ order_no: string; cancelled_at: Date | null }[]>`SELECT order_no, cancelled_at FROM "Order" WHERE id = ${orderId} FOR SHARE`;
  if (row?.cancelled_at) throw new HttpError(400, `Order ${row.order_no} is cancelled, so no field job can be booked on it.`);
}

/**
 * The active area with this name, whatever its case. The admin owns area names in the Master
 * Library (Q25), so a job may only pick from that list: an unknown or archived name is refused,
 * never added. A job already in an area that was archived since may keep it.
 */
export async function listedArea(tx: Prisma.TransactionClient, name: string, keepId?: number | null) {
  const found = await tx.area.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
  if (!found || (!found.is_active && found.id !== keepId)) {
    throw new HttpError(400, "Area not in the list. Ask the admin to add it in Master Library.");
  }
  return found;
}

/** The active area named by one of the order's store locations, or null when none matches. */
async function areaFromStores(tx: Prisma.TransactionClient, orderId: number, storeIds: number[]) {
  const stores = await tx.orderStore.findMany({
    where: { order_id: orderId, ...(storeIds.length ? { id: { in: storeIds } } : {}) },
    select: { location: true },
    orderBy: { s_no: "asc" },
  });
  const names = [...new Set(stores.map((s) => s.location.trim()).filter(Boolean))];
  for (const name of names) {
    const found = await tx.area.findFirst({ where: { name: { equals: name, mode: "insensitive" }, is_active: true } });
    if (found) return found;
  }
  return null;
}

/**
 * Check a create/edit payload against the database and turn it into the values to store.
 * Throws HttpError with a message a manager can act on.
 */
async function resolveJobInput(
  tx: Prisma.TransactionClient,
  body: unknown,
  current?: { id: number; start: string; end: string; memberIds: number[]; areaId: number | null; orderId: number | null; storeIds: number[] },
) {
  const excludeJobId = current?.id;
  const parsed = workJobSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, "Invalid input", { errors: sanitizeZodErrors(parsed.error) });
  const input = parsed.data;
  const start = input.start_date;
  const end = input.end_date || input.start_date;
  if (daysBetween(start, end) + 1 > MAX_JOB_DAYS) {
    throw new HttpError(400, `A job can run at most ${MAX_JOB_DAYS} days. Split longer work into several jobs.`);
  }

  const order = input.order_id
    ? await tx.order.findUnique({ where: { id: input.order_id }, select: { id: true, order_no: true, client_name: true, created_by: true, branch_id: true } })
    : null;
  if (input.order_id && !order) throw new HttpError(400, "That order does not exist.");
  // A job already on the order was stopped with it, so only a new link is checked.
  if (order && order.id !== current?.orderId) await assertNotCancelled(tx, order.id);

  if (input.store_ids.length) {
    if (!order) throw new HttpError(400, "Pick the order before choosing its stores.");
    const stores = await tx.orderStore.findMany({ where: { id: { in: input.store_ids }, order_id: order.id }, select: { id: true } });
    if (stores.length !== new Set(input.store_ids).size) throw new HttpError(400, "Some of the chosen stores are not on this order.");
  }
  // A team may be booked while printing is still running (owner, 2026-12-20; refused from
  // 2026-12-12). The form says which stores are still printing; installation waits for them.

  // No area typed: take it from the order's store location when that name is in the area list
  // (the chosen stores first, else any store on the order). Zone Board needs it (2026-12-11).
  const area = input.area_name
    ? await listedArea(tx, input.area_name, current?.areaId)
    : order
      ? await areaFromStores(tx, order.id, input.store_ids)
      : null;
  // Taken from the area when not picked. In the branch's own city it is never Out of Base City, whatever
  // was picked (owner, 2027-01-01); in its other Base City places the pick stands.
  if (area) {
    const branch = order?.branch_id ?? currentBranch();
    const where = localityOf(area, branch);
    if (!input.locality || (where === "LOCAL" && branch !== null && (await cityBranchId(tx, area)) === branch)) input.locality = where;
  }
  // New jobs must say where they are; an older job is only asked when someone edits it to add one.
  if (!current) {
    if (!input.locality) throw new HttpError(400, "Choose Base City or Out of Base City for this job.");
    if (!area) throw new HttpError(400, "Pick the area for this job.");
  }
  if (input.custom_name && !area) throw new HttpError(400, "Pick the area for this job.");

  // The CSM chosen on the form, else the CSM who raised the order.
  let csmUserId = input.csm_user_id ?? null;
  if (!csmUserId && order?.created_by) {
    const creator = await tx.user.findUnique({ where: { id: order.created_by }, select: { role: true, extra_roles: true } });
    if (creator && holdsRole(creator, "CSM")) csmUserId = order.created_by;
  }
  // A custom job is for no client's order, so it needs no CSM (owner, 2026-12-27).
  if (!csmUserId && !input.custom_name) throw new HttpError(400, "Pick the CSM for this job.");
  const csm = csmUserId ? await tx.user.findUnique({ where: { id: csmUserId }, select: { role: true, extra_roles: true, is_active: true } }) : null;
  if (csmUserId && (!csm || !holdsRole(csm, "CSM") || !csm.is_active)) throw new HttpError(400, "Pick an active CSM.");
  const ownCode = csmUserId ? await tx.csmCode.findFirst({ where: { user_id: csmUserId, kind: "CSM", is_active: true }, orderBy: { code: "asc" } }) : null;

  if (input.csm2_code_id) {
    const code = await tx.csmCode.findUnique({ where: { id: input.csm2_code_id } });
    if (!code || !code.is_active) throw new HttpError(400, "Pick an active CSM code.");
    if (code.id === ownCode?.id) throw new HttpError(400, "The second CSM code must differ from the first CSM's.");
  }

  const people = (await tx.user.findMany({
    where: { id: { in: input.member_ids } },
    select: { id: true, name: true, role: true, extra_roles: true, is_active: true },
  })).map(fieldPerson).map((person) => {
    const role = input.member_roles?.[person.id] ?? person.role;
    if (!role || !person.field_roles.includes(role)) throw new HttpError(400, person.name + " is not eligible for the selected field role.");
    return { ...person, role };
  });
  if (people.length !== input.member_ids.length) throw new HttpError(400, "One of the chosen people does not exist.");
  const inactive = people.filter((p) => !p.is_active);
  if (inactive.length) throw new HttpError(400, `${inactive.map((p) => p.name).join(", ")} is deactivated.`);
  // Any mix of roles is fine, nobody included (Q17/Q18): there is no team rule left to check.

  // Queue behind any other save touching these people (jobs, leave, overtime).
  await lockPeople(tx, input.member_ids);

  // Leave is a hard stop: "Allow 2nd job" does not override it. On an edit, people already
  // on the job are re-checked only when the dates change, so a job can still be edited
  // after leave was recorded over it on purpose.
  const datesChanged = !current || current.start !== start || current.end !== end;
  const leaveCheckIds = datesChanged ? input.member_ids : input.member_ids.filter((m) => !current!.memberIds.includes(m));
  const onLeave = await findLeaveClashes(tx, { userIds: leaveCheckIds, start, end });
  if (onLeave.length) {
    const names = [...new Set(onLeave.map((l) => l.name))].join(", ");
    throw new HttpError(409, `${names} ${onLeave.length === 1 ? "is" : "are"} on leave on these dates. Pick someone else or change the dates.`, {
      leave_conflicts: onLeave,
    });
  }

  if (!input.allow_double_booking) {
    const conflicts = await findConflicts(tx, { userIds: input.member_ids, start, end, excludeJobId });
    if (conflicts.length) {
      const names = [...new Set(conflicts.map((c) => c.name))].join(", ");
      throw new HttpError(409, `${names} already ${conflicts.length === 1 ? "has" : "have"} work on these dates. Change the team or dates, or book them anyway.`, { conflicts });
    }
  }

  return {
    order,
    area,
    people,
    start,
    end,
    data: {
      order_id: order?.id ?? null,
      custom_name: input.custom_name || null,
      start_date: parseDay(start),
      end_date: parseDay(end),
      csm_user_id: csmUserId,
      csm_code_id: ownCode?.id ?? null,
      csm2_code_id: input.csm2_code_id ?? null,
      work_details: input.work_details || null,
      area_id: area?.id ?? null,
      locality: input.locality ?? null,
      route: input.route || null,
      extra_tag: input.extra_tag ? input.extra_tag.toUpperCase() : null,
      instructions: input.instructions || null,
      allow_double_booking: input.allow_double_booking,
      sub_vendor_name: input.sub_vendor_name || null,
      sub_vendor_phone: input.sub_vendor_phone || null,
    },
    store_ids: [...new Set(input.store_ids)],
  };
}

/** Plain-language summary for notifications: "ORD260123 · Big C Kurnool board fixing · Kurnool · 21–23 Oct". */
function jobSummary(job: JobBrief) {
  return [job.order?.order_no ?? job.custom_name, job.work_details, jobPlace(job), jobWhen(job)].filter(Boolean).join(" · ");
}

type JobBrief = { id: number; custom_name: string | null; work_details: string | null; area: { name: string } | null; locality: string | null; start_date: Date; end_date: Date; order: { id: number; order_no: string } | null };

/** "21 Oct" or "21 Oct – 23 Oct". */
function jobWhen(job: Pick<JobBrief, "start_date" | "end_date">) {
  const fmt = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  return dayKey(job.start_date) === dayKey(job.end_date) ? fmt(job.start_date) : `${fmt(job.start_date)} – ${fmt(job.end_date)}`;
}

/** Order number, work, area and dates: the shared variables of the field-staff WhatsApp templates. */
const jobVars = (job: JobBrief) => [orderVar(job), workVar(job), placeVar(job), jobWhen(job)];
const jobRef = (job: JobBrief) => ({ type: "work_job" as const, id: job.id, orderId: job.order?.id ?? null });
const orderVar = (job: JobBrief) => job.order?.order_no ?? job.custom_name ?? "order to be confirmed";
const workVar = (job: JobBrief) => job.work_details ?? "details to follow";
const placeVar = (job: JobBrief) => jobPlace(job) ?? "location to be confirmed";

/** Where a job notification leads: "job/12/30" (job 12 on order 30), the same form as /go links. */
const jobLink = (job: Pick<JobBrief, "id" | "order">) => `job/${job.id}${job.order ? `/${job.order.id}` : ""}`;

/** Tell field staff about their jobs (no order link: they have no order page to open). */
async function notifyPeople(userIds: number[], title: string, body: string, kind = "info", link: string | null = null) {
  await Promise.all(userIds.map((id) => notifyUser(id, title, body, kind, null, link).catch((e) => console.error("notify failed", e))));
}

/** The CSM who should hear about a job: the one on the job, else the code's user, else whoever raised the order. */
const csmUserOf = (job: JobRow) => job.csm_user_id ?? job.csmCode?.user?.id ?? job.order?.created_by ?? null;

// ---------------------------------------------------------------------------
// List / read
// ---------------------------------------------------------------------------

export const listJobs = async (req: Request, res: Response) => {
  try {
    const from = dayQuery.safeParse(req.query.from).success ? String(req.query.from) : addDays(todayIST(), -7);
    const to = dayQuery.safeParse(req.query.to).success ? String(req.query.to) : addDays(todayIST(), 14);
    // Looking up one order's work (from its order page) means all of it, whatever the dates.
    const wholeOrder = !!req.query.order_id && !req.query.from && !req.query.to;
    const where: Prisma.WorkJobWhereInput = wholeOrder
      ? {}
      : { start_date: { lte: parseDay(to) }, end_date: { gte: parseDay(from) } };
    if (req.query.status) {
      where.status = { in: String(req.query.status).split(",").filter(Boolean) as WorkJobStatus[] };
    }
    if (req.query.user_id) where.members = { some: { user_id: parseId(req.query.user_id) } };
    if (req.query.area_id) where.area_id = parseId(req.query.area_id);
    if (req.query.csm_code_id) {
      const id = parseId(req.query.csm_code_id);
      where.OR = [{ csm_code_id: id }, { csm2_code_id: id }];
    }
    if (req.query.locality === "LOCAL" || req.query.locality === "NON_LOCAL") where.locality = req.query.locality;
    if (req.query.locality === "NOT_SET") where.locality = null;
    if (req.query.area) where.area = { name: { equals: String(req.query.area), mode: "insensitive" } };
    if (req.query.order_id) where.order_id = parseId(req.query.order_id);
    if (req.query.q) {
      const q = String(req.query.q);
      where.AND = [{
        OR: [
          // Numbers issued before jobs went by their order's number still find the job.
          { job_no: { contains: q, mode: "insensitive" } },
          { work_details: { contains: q, mode: "insensitive" } },
          { custom_name: { contains: q, mode: "insensitive" } },
          { order: { order_no: { contains: q, mode: "insensitive" } } },
          { order: { client_name: { contains: q, mode: "insensitive" } } },
          { order: { client_name: { in: await clientsByShortName(q) } } },
        ],
      }];
    }

    const jobs = await prisma.workJob.findMany({
      where,
      include: jobInclude,
      orderBy: [{ start_date: "asc" }, { id: "asc" }],
      take: 500,
    });
    return res.status(200).json({ from, to, jobs: jobs.map(serializeJob) });
  } catch (err) {
    return sendError(res, err);
  }
};

export const getJob = async (req: Request, res: Response) => {
  try {
    const job = await prisma.workJob.findUnique({ where: { id: parseId(req.params.id) }, include: jobInclude });
    if (!job) return res.status(404).json({ message: "Job not found" });
    return res.status(200).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// Create / edit
// ---------------------------------------------------------------------------

/** Tells the team and the CSM about a new job. */
export async function announceNewJob(job: JobRow, title = `New job${onOrder(job)}`) {
  await notifyPeople(job.members.map((m) => m.user_id), title, jobSummary(job), "info", jobLink(job));
  await queueWhatsAppAfter("JOB_ASSIGNED", job.members.map((m) => m.user_id), jobVars(job), jobRef(job));
  const csm = csmUserOf(job);
  if (csm) {
    const vendor = job.sub_vendor_name ? [`${job.sub_vendor_name} (sub vendor, ${job.sub_vendor_phone})`] : [];
    const team = [...vendor, ...job.members.map((m) => m.user.name)].join(", ");
    await notifyUser(csm, `Team assigned${job.order ? ` for ${job.order.order_no}` : ""}`, `${jobSummary(job)} — ${team}`, "info", job.order?.id ?? null, jobLink(job)).catch(() => {});
    await queueWhatsAppAfter(
      "JOB_UPDATE",
      [csm],
      [orderVar(job), workVar(job), "assigned", `${placeVar(job)}, ${jobWhen(job)}. Team: ${team || "none yet"}`],
      jobRef(job),
    );
  }
}

/**
 * POST /api/work-jobs/route-plan — one team, one date, several orders in visit order (D19).
 * Each stop is saved as an ordinary job. The first stop is checked against the team's other
 * work and holds their calendar; the later stops share the day, so they do not clash with it.
 */
export const createRoutePlan = async (req: Request, res: Response) => {
  try {
    const parsed = routePlanSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    }
    const plan = parsed.data;
    const { planId, jobs } = await withAudit(req.user!.id, async (tx) => {
      const made = await tx.routePlan.create({ data: { day: parseDay(plan.date), created_by: req.user!.id } });
      const jobs: JobRow[] = [];
      for (const [i, stop] of plan.stops.entries()) {
        let r;
        try {
          r = await resolveJobInput(tx, {
            ...stop,
            start_date: plan.date,
            end_date: plan.date,
            member_ids: plan.member_ids,
            member_roles: plan.member_roles,
            sub_vendor_name: plan.sub_vendor_name,
            sub_vendor_phone: plan.sub_vendor_phone,
            allow_double_booking: i === 0 ? plan.allow_double_booking : true,
          });
        } catch (err) {
          // Say which stop the problem is on.
          if (err instanceof HttpError) throw new HttpError(err.status, `Stop ${i + 1}: ${err.message}`, err.body);
          throw err;
        }
        const blocks = blocksCalendar({ status: "ASSIGNED", allow_double_booking: r.data.allow_double_booking });
        jobs.push(
          await tx.workJob.create({
            data: {
              ...r.data,
              route_plan_id: made.id,
              route_seq: i + 1,
              created_by: req.user!.id,
              members: {
                create: r.people.map((p) => ({
                  user_id: p.id,
                  slot_role: p.role,
                  start_date: r.data.start_date,
                  end_date: r.data.end_date,
                  blocks_calendar: blocks,
                })),
              },
              stores: { create: r.store_ids.map((order_store_id) => ({ order_store_id })) },
            },
            include: jobInclude,
          }),
        );
      }
      return { planId: made.id, jobs };
    });

    for (const job of jobs) await announceNewJob(job, `Route stop ${job.route_seq} of ${jobs.length}${onOrder(job)}`);
    return res.status(201).json({ route_plan_id: planId, jobs: jobs.map(serializeJob) });
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * GET /api/work-jobs/route-suggestions?order_id=&date=&exclude=1,2 — other open orders in the
 * same area as the first stop, then the same district (the owner's idea for Out of Base City trips). An
 * order counts when one of its uninstalled stores sits at a listed area. Ready orders (all
 * production done) come first.
 */
export const routeSuggestions = async (req: Request, res: Response) => {
  try {
    const orderId = parseId(req.query.order_id);
    const exclude = String(req.query.exclude ?? "")
      .split(",")
      .map((x) => parseInt(x, 10))
      .filter((x) => Number.isInteger(x));
    const first = await prisma.orderStore.findMany({ where: { order_id: orderId }, select: { location: true } });
    const firstNames = [...new Set(first.map((s) => s.location.trim().toLowerCase()).filter(Boolean))];
    const areas = await prisma.area.findMany({ where: { is_active: true }, select: { id: true, name: true, district: true } });
    const byName = new Map(areas.map((a) => [a.name.trim().toLowerCase(), a]));
    const home = firstNames.map((n) => byName.get(n)).filter((a): a is (typeof areas)[number] => !!a);
    if (home.length === 0) return res.json({ area: null, district: null, orders: [] });
    const homeNames = new Set(home.map((a) => a.name.toLowerCase()));
    const districts = new Set(home.map((a) => a.district?.trim().toLowerCase()).filter((d): d is string => !!d));
    const nearNames = areas.filter((a) => a.district && districts.has(a.district.trim().toLowerCase())).map((a) => a.name);

    const candidates = await prisma.order.findMany({
      where: {
        id: { notIn: [orderId, ...exclude] },
        status: "Active",
        is_lump_sum: false,
        stores: { some: { installed_at: null, location: { in: [...homeNames, ...nearNames], mode: "insensitive" } } },
      },
      select: {
        id: true,
        order_no: true,
        client_name: true,
        creator_name: true,
        stores: {
          where: { installed_at: null },
          select: {
            id: true,
            s_no: true,
            store_name: true,
            location: true,
            no_printing: true,
            items: { select: { ...redoSelect, production_completed: true, machine_id: true, returned_at: true, installed_at: true, assignments: { select: { id: true }, take: 1 } } },
          },
          orderBy: { s_no: "asc" },
        },
      },
      take: 60,
    });
    // Every store still to install shows, each saying whether its printing is done: a team may go
    // before printing ends (owner, 2026-12-20).
    const orders = candidates
      .flatMap((o) => {
        const open = o.stores.map(({ items, ...s }) => ({ ...s, ready: isProduced(items, s.no_printing) }));
        const done = open.filter((s) => s.ready);
        const here = open.filter((s) => homeNames.has(s.location.trim().toLowerCase()));
        if (here.length === 0 && !open.some((s) => nearNames.some((n) => n.toLowerCase() === s.location.trim().toLowerCase()))) return [];
        return [
          {
            id: o.id,
            order_no: o.order_no,
            client_name: o.client_name,
            csm_name: o.creator_name,
            match: here.length > 0 ? ("area" as const) : ("district" as const),
            /** Every store still to install is printed, so the whole order can go. */
            ready: done.length === o.stores.length,
            stores: open,
          },
        ];
      })
      .sort((a, b) => (a.match === b.match ? 0 : a.match === "area" ? -1 : 1) || Number(b.ready) - Number(a.ready))
      .slice(0, 30);
    return res.json({ area: home[0]!.name, district: home[0]!.district ?? null, orders });
  } catch (err) {
    return sendError(res, err);
  }
};

/** Checks the form's values and saves the job with its team. Also used to approve a custom job. */
export async function saveNewJob(tx: Prisma.TransactionClient, body: unknown, createdBy: number) {
  const r = await resolveJobInput(tx, body);
  const blocks = blocksCalendar({ status: "ASSIGNED", allow_double_booking: r.data.allow_double_booking });
  return tx.workJob.create({
    data: {
      ...r.data,
      created_by: createdBy,
      members: {
        create: r.people.map((p) => ({
          user_id: p.id,
          slot_role: p.role,
          start_date: r.data.start_date,
          end_date: r.data.end_date,
          blocks_calendar: blocks,
        })),
      },
      stores: { create: r.store_ids.map((order_store_id) => ({ order_store_id })) },
    },
    include: jobInclude,
  });
}

export const createJob = async (req: Request, res: Response) => {
  try {
    const job = await withAudit(req.user!.id, (tx) => saveNewJob(tx, req.body, req.user!.id));

    await announceNewJob(job);
    return res.status(201).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

export const updateJob = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const { job, added, removed } = await withAudit(req.user!.id, async (tx) => {
      await lockRows(tx, "WorkJob", [id]);
      const current = await tx.workJob.findUnique({ where: { id }, include: { members: true, stores: { select: { order_store_id: true } } } });
      if (!current) throw new HttpError(404, "Job not found");
      if (!EDITABLE_STATUSES.includes(current.status)) {
        throw new HttpError(400, `A ${current.status.toLowerCase()} job cannot be edited.${current.status === "COMPLETED" ? " Reopen it first." : ""}`);
      }
      const r = await resolveJobInput(tx, req.body, {
        id,
        start: dayKey(current.start_date),
        end: dayKey(current.end_date),
        memberIds: current.members.map((m) => m.user_id),
        areaId: current.area_id,
        orderId: current.order_id,
        storeIds: current.stores.map((s) => s.order_store_id),
      });
      const blocks = blocksCalendar({ status: current.status, allow_double_booking: r.data.allow_double_booking });
      const before = new Set(current.members.map((m) => m.user_id));
      const after = new Set(r.people.map((p) => p.id));
      const removed = [...before].filter((u) => !after.has(u));
      const added = [...after].filter((u) => !before.has(u));

      if (removed.length) await tx.workJobMember.deleteMany({ where: { job_id: id, user_id: { in: removed } } });
      for (const person of r.people.filter((p) => before.has(p.id) && req.body.member_roles?.[p.id])) {
        await tx.workJobMember.updateMany({ where: { job_id: id, user_id: person.id }, data: { slot_role: person.role } });
      }
      // Kept members take the new dates and booking state.
      await tx.workJobMember.updateMany({
        where: { job_id: id },
        data: { start_date: r.data.start_date, end_date: r.data.end_date, blocks_calendar: blocks },
      });
      for (const p of r.people.filter((p) => added.includes(p.id))) {
        await tx.workJobMember.create({
          data: { job_id: id, user_id: p.id, slot_role: p.role, start_date: r.data.start_date, end_date: r.data.end_date, blocks_calendar: blocks },
        });
      }
      await tx.workJobStore.deleteMany({ where: { job_id: id } });
      if (r.store_ids.length) await tx.workJobStore.createMany({ data: r.store_ids.map((order_store_id) => ({ job_id: id, order_store_id })) });

      await assertOrderCanChange(tx, id, current.order_id, r.data.order_id);
      const job = await tx.workJob.update({ where: { id }, data: r.data, include: jobInclude });
      return { job, added, removed };
    });

    if (added.length) {
      await notifyPeople(added, `New job${onOrder(job)}`, jobSummary(job), "info", jobLink(job));
      await queueWhatsAppAfter("JOB_ASSIGNED", added, jobVars(job), jobRef(job));
    }
    if (removed.length) {
      await notifyPeople(removed, `Removed from the job${onOrder(job)}`, `You are no longer on ${jobSummary(job)}.`, "warning", jobLink(job));
      await queueWhatsAppAfter("JOB_REMOVED", removed, jobVars(job), jobRef(job));
    }
    return res.status(200).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/**
 * PUT /api/work-jobs/:id/status, and /api/csm-jobs/:id/status for a sub vendor's job only: a sub
 * vendor has no login, so the job's or the order's CSM may start and complete it (2026-12-25).
 */
export const setJobStatus = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const parsed = workJobStatusSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { status, reason } = parsed.data;
    const byCsm = req.user!.role === "CSM";

    const { job, from } = await withAudit(req.user!.id, async (tx) => {
      await lockRows(tx, "WorkJob", [id]);
      const current = await tx.workJob.findFirst({ where: byCsm ? { AND: [{ id }, vendorJobsOf(req.user!.id)] } : { id } });
      if (!current) throw new HttpError(404, "Job not found");
      if (byCsm && (current.status === "COMPLETED" || (status !== "STARTED" && status !== "COMPLETED"))) {
        throw new HttpError(403, "The Production Manager makes this change.");
      }
      if (!STATUS_TRANSITIONS[current.status].includes(status)) {
        throw new HttpError(400, `A job that is ${current.status.toLowerCase()} cannot be moved to ${status.toLowerCase()}.`);
      }
      if (current.status === "COMPLETED") await assertNotCancelled(tx, current.order_id);
      const now = new Date();
      // A manager's decision settles whatever the team asked for.
      const data: Prisma.WorkJobUncheckedUpdateInput = { status, field_flag: null, field_flag_reason: null, field_flag_at: null, field_flag_by: null };
      if (status === "STARTED" && !current.started_at) {
        data.started_at = now;
        data.started_by = req.user!.id;
      }
      if (status === "COMPLETED") {
        data.completed_at = now;
        data.completed_by = req.user!.id;
      }
      if (current.status === "COMPLETED") {
        // Reopened: the earlier completion no longer stands.
        data.completed_at = null;
        data.completed_by = null;
        data.completion_note = null;
      }
      if (status === "CANCELLED") {
        data.cancelled_at = now;
        data.cancel_reason = reason ?? null;
      }
      // Reopening a completed job, or un-holding, re-books its people; make sure that is
      // still possible before saving. Cancelling frees them.
      const blocks = blocksCalendar({ status, allow_double_booking: current.allow_double_booking });
      if (blocks && !current.allow_double_booking) {
        const members = await tx.workJobMember.findMany({ where: { job_id: id }, select: { user_id: true } });
        const conflicts = await findConflicts(tx, {
          userIds: members.map((m) => m.user_id),
          start: dayKey(current.start_date),
          end: dayKey(current.end_date),
          excludeJobId: id,
        });
        if (conflicts.length) throw new HttpError(409, "Someone on this team has been booked elsewhere for these dates.", { conflicts });
      }
      await tx.workJobMember.updateMany({ where: { job_id: id }, data: { blocks_calendar: blocks } });
      const job = await tx.workJob.update({ where: { id }, data, include: jobInclude });
      if (status === "CANCELLED" && current.route_plan_id && !current.allow_double_booking) await passRouteHold(tx, current.route_plan_id, id);
      return { job, from: current.status };
    });

    if (status === "CANCELLED") {
      await notifyPeople(job.members.map((m) => m.user_id), `Job${onOrder(job)} cancelled`, `${jobSummary(job)}. Reason: ${reason}`, "warning", jobLink(job));
      await queueWhatsAppAfter("JOB_CANCELLED", job.members.map((m) => m.user_id), [...jobVars(job), reason], jobRef(job));
    }
    if (byCsm) {
      await notifyRole("OPERATION_MANAGER", `Job${onOrder(job)} ${status.toLowerCase()} by the sub vendor`, `${jobSummary(job)} — ${job.sub_vendor_name}, marked by ${req.user!.name}`, status === "COMPLETED" ? "success" : "info", job.order?.id ?? null, jobLink(job), job.branch_id).catch(() => {});
    }
    const csm = csmUserOf(job);
    if (csm && csm !== req.user!.id && (status === "COMPLETED" || status === "HOLD" || status === "CANCELLED" || (status === "STARTED" && from === "ASSIGNED"))) {
      await notifyUser(csm, `Job${onOrder(job)} ${status === "HOLD" ? "on hold" : status.toLowerCase()}`, jobSummary(job), status === "COMPLETED" ? "success" : "info", job.order?.id ?? null, jobLink(job)).catch(() => {});
      await queueWhatsAppAfter(
        "JOB_UPDATE",
        [csm],
        [orderVar(job), workVar(job), status === "HOLD" ? "on hold" : status.toLowerCase(), reason || `${placeVar(job)}, ${jobWhen(job)}`],
        jobRef(job),
      );
    }
    return res.status(200).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// Pickers and boards
// ---------------------------------------------------------------------------

/** Orders to pick from when creating a job: the newest first, with their stores. */
export const orderOptions = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const orders = await prisma.order.findMany({
      where: q
        ? {
            cancelled_at: null,
            OR: [
              { order_no: { contains: q, mode: "insensitive" } },
              { client_name: { contains: q, mode: "insensitive" } },
              { client_name: { in: await clientsByShortName(q) } },
              { stores: { some: { store_name: { contains: q, mode: "insensitive" } } } },
            ],
          }
        : { cancelled_at: null },
      select: {
        id: true,
        order_no: true,
        client_name: true,
        status: true,
        created_by: true,
        creator_name: true,
        branch_id: true,
        is_lump_sum: true,
        stores: {
          select: {
            id: true,
            s_no: true,
            store_name: true,
            location: true,
            installed_at: true,
            no_printing: true,
            items: { select: { ...redoSelect, production_completed: true, machine_id: true, returned_at: true, installed_at: true, assignments: { select: { id: true }, take: 1 } } },
          },
          orderBy: { s_no: "asc" },
        },
      },
      orderBy: { id: "desc" },
      take: 20,
    });
    // The CSM code each order's creator uses, so the form can pre-fill it.
    const creatorIds = [...new Set(orders.map((o) => o.created_by).filter(Boolean) as number[])];
    const codes = await prisma.csmCode.findMany({ where: { user_id: { in: creatorIds }, kind: "CSM", is_active: true }, orderBy: { code: "asc" } });
    const codeFor = new Map<number, { id: number; code: string }>();
    for (const c of codes) if (c.user_id && !codeFor.has(c.user_id)) codeFor.set(c.user_id, { id: c.id, code: c.code });
    // Each order's area, read from its store locations by the same rule as areaFromStores, so
    // the picker can say where the order is (Base City / Out of Base City, area, district). One query for all.
    const names = [...new Set(orders.flatMap((o) => o.stores.map((s) => s.location.trim())).filter(Boolean))];
    const areas = names.length
      ? await prisma.area.findMany({
          where: { is_active: true, OR: names.map((n) => ({ name: { equals: n, mode: "insensitive" as const } })) },
          select: { name: true, base_branch_id: true, district: true },
        })
      : [];
    const areaByName = new Map(areas.map((a) => [a.name.trim().toLowerCase(), a]));
    const areaOf = (stores: { location: string }[], branch: number | null) => {
      for (const s of stores) {
        const found = areaByName.get(s.location.trim().toLowerCase());
        if (found) return { name: found.name, district: found.district, locality: localityOf(found, branch) };
      }
      return null;
    };
    return res.status(200).json({
      orders: orders.map(({ is_lump_sum, stores, ...o }) => {
        // A team can go only to printed stores (owner, 2026-12-12); lump-sum orders have no lines,
        // and a direct-install store needs no printing (2026-12-13).
        const shown = stores.map(({ items, installed_at, ...s }) => {
          // Work made again on an installed store still needs a team, even once its order is closed.
          const again = installed_at ? items.filter(isRedoToFit) : [];
          return {
            ...s,
            installed: !!installed_at && !again.length,
            again: again.length,
            ready: is_lump_sum || (again.length ? again.every((i) => i.production_completed) : isProduced(items, s.no_printing)),
          };
        });
        const open = shown.filter((s) => !s.installed);
        return {
          ...o,
          stores: shown,
          /** Every store still to install is printed, so a job may cover the whole order. */
          ready: open.every((s) => s.ready),
          csm_code: o.created_by ? (codeFor.get(o.created_by) ?? null) : null,
          area: areaOf(stores, o.branch_id),
        };
      }),
    });
  } catch (err) {
    return sendError(res, err);
  }
};

const staffSelect = { id: true, name: true, role: true, extra_roles: true, phone: true, username: true } as const;

/** Active CSMs, for the job form's dropdown. */
export const csmOptions = async (_req: Request, res: Response) => {
  try {
    const main = await defaultBranchId();
    const rows = await prisma.user.findMany({ where: { ...withRole("CSM"), is_active: true }, select: { id: true, name: true, branch_id: true, branch: { select: { code: true, is_default: true } } }, orderBy: { name: "asc" } });
    // Head office picks from every branch, so another branch's CSM carries its code.
    const csms = rows.map(({ branch, ...u }) => ({ ...u, branch_id: u.branch_id ?? main, branch_code: branch && !branch.is_default ? branch.code : null }));
    return res.status(200).json({ csms });
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * The Operation Manager's dashboard. Over a date range: how many jobs run in Hyderabad, in
 * non-local areas, or with no location yet, optionally within one area; and who is free on
 * every one of those days. Everyone on any job in the range counts as busy, whatever its area.
 */
export const overview = async (req: Request, res: Response) => {
  try {
    const from = dayQuery.safeParse(req.query.from).success ? String(req.query.from) : todayIST();
    const to = dayQuery.safeParse(req.query.to).success && String(req.query.to) >= from ? String(req.query.to) : from;
    const area = String(req.query.area ?? "").trim().toLowerCase();
    const [staff, jobs, leave] = await Promise.all([
      prisma.user.findMany({ where: { ...withAnyRole(FIELD_ROLES), is_active: true, deleted_at: null }, select: { id: true, name: true, role: true, extra_roles: true, username: true }, orderBy: { name: "asc" } }),
      prisma.workJob.findMany({
        where: { status: { not: "CANCELLED" }, start_date: { lte: parseDay(to) }, end_date: { gte: parseDay(from) } },
        select: { locality: true, area: { select: { name: true } }, members: { select: { user_id: true } } },
      }),
      prisma.leaveRecord.findMany({
        where: { cancelled_at: null, status: "APPROVED", from_date: { lte: parseDay(to) }, to_date: { gte: parseDay(from) } },
        select: { user_id: true },
      }),
    ]);
    const unavailable = new Set([...leave.map((l) => l.user_id), ...jobs.flatMap((j) => j.members.map((m) => m.user_id))]);
    const free = (role: string) => staff.map(fieldPerson).map(withEmpCode).filter((s) => s.role === role && !unavailable.has(s.id));
    const shown = area ? jobs.filter((j) => j.area?.name.toLowerCase() === area) : jobs;
    return res.status(200).json({
      from,
      to,
      jobs: {
        total: shown.length,
        LOCAL: shown.filter((j) => j.locality === "LOCAL").length,
        NON_LOCAL: shown.filter((j) => j.locality === "NON_LOCAL").length,
        NOT_SET: shown.filter((j) => !j.locality).length,
      },
      free: { PASTER: free("PASTER"), HELPER: free("HELPER"), DRIVER: free("DRIVER") },
      areas: [...new Set(jobs.flatMap((j) => (j.area ? [j.area.name] : [])))].sort((a, b) => a.localeCompare(b)),
    });
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * Who is reading the grid, the board or a job's details, and so how much of it they get.
 * Managers get everything. A CSM gets every job read-only, each marked whether it is his, and
 * is told who is on leave but not why. Field staff get only their own row and the jobs they
 * are on, without anyone else's name. Each is a separate route, so the role decides this and
 * nothing in the request can widen it.
 */
type Viewer = { role: "manager" } | { role: "csm"; userId: number } | { role: "field"; userId: number };
const MANAGER: { role: "manager" } = { role: "manager" };

/** A job as a CSM reads it carries `mine`, so his page knows which jobs he may update. */
function jobFor(viewer: Viewer, job: JobRow) {
  const s = serializeJob(job);
  return viewer.role === "csm" ? { ...s, mine: isCsmsJob(job, viewer.userId) } : s;
}

/** A job with its order's stores and items, for reading from the grid. Rates and amounts stay out. */
async function jobDetailsFor(viewer: Exclude<Viewer, { role: "field" }>, id: number) {
  const job = await prisma.workJob.findUnique({ where: { id }, include: jobInclude });
  if (!job) throw new HttpError(404, "Job not found");
  const stores = job.order_id
    ? await prisma.orderStore.findMany({
        where: { order_id: job.order_id },
        orderBy: { s_no: "asc" },
        select: {
          id: true,
          s_no: true,
          store_name: true,
          location: true,
          items: {
            where: { OR: [STORE_LINE, { redo_state: "APPROVED" }] },
            orderBy: { s_no: "asc" },
            select: { id: true, s_no: true, redo_kind: true, media: true, width_inches: true, height_inches: true, qty: true, total_sft: true },
          },
        },
      })
    : [];
  return {
    job: jobFor(viewer, job),
    order_stores: stores.map((s) => ({
      ...s,
      items: s.items.map((i) => ({
        ...i,
        width_inches: Number(i.width_inches),
        height_inches: Number(i.height_inches),
        qty: Number(i.qty),
        total_sft: Number(i.total_sft),
      })),
    })),
  };
}

export const jobDetails = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await jobDetailsFor(MANAGER, parseId(req.params.id)));
  } catch (err) {
    return sendError(res, err);
  }
};

/** One day: who is free, who is on which job, and every job running that day. */
async function boardFor(viewer: Exclude<Viewer, { role: "field" }>, rawDate: unknown) {
  const date = dayQuery.safeParse(rawDate).success ? String(rawDate) : todayIST();
  const day = parseDay(date);
  const [staff, jobs, leave] = await Promise.all([
    prisma.user.findMany({ where: { ...withAnyRole(FIELD_ROLES), is_active: true, deleted_at: null }, select: staffSelect, orderBy: { name: "asc" } }),
    prisma.workJob.findMany({
      where: { status: { not: "CANCELLED" }, start_date: { lte: day }, end_date: { gte: day } },
      include: jobInclude,
      orderBy: [{ route_plan_id: { sort: "asc", nulls: "last" } }, { route_seq: "asc" }, { id: "asc" }],
    }),
    prisma.leaveRecord.findMany({ where: { cancelled_at: null, status: "APPROVED", from_date: { lte: day }, to_date: { gte: day } } }),
  ]);
  // Why someone is on leave stays between them and their managers.
  const leaveByUser = new Map(
    leave.map((l) => [
      l.user_id,
      { id: l.id, from_date: dayKey(l.from_date), to_date: dayKey(l.to_date), reason: viewer.role === "manager" ? l.reason : null },
    ]),
  );
  const jobsByUser = new Map<number, { job_id: number; order_no: string | null; custom_name: string | null; label: string }[]>();
  for (const j of jobs) {
    for (const m of j.members) {
      const list = jobsByUser.get(m.user_id) ?? [];
      list.push({ job_id: j.id, order_no: j.order?.order_no ?? null, custom_name: j.custom_name, label: gridLabel(j) });
      jobsByUser.set(m.user_id, list);
    }
  }
  const people = staff.map(fieldPerson).map(withEmpCode).map((s) => ({ ...s, jobs: jobsByUser.get(s.id) ?? [], leave: leaveByUser.get(s.id) ?? null }));
  const free = (role: string) => people.filter((p) => p.role === role && p.jobs.length === 0 && !p.leave);
  return {
    date,
    counts: {
      jobs: jobs.length,
      free_pasters: free("PASTER").length,
      free_helpers: free("HELPER").length,
      free_drivers: free("DRIVER").length,
      busy: people.filter((p) => p.jobs.length > 0).length,
      double_booked: people.filter((p) => p.jobs.length > 1).length,
      on_leave: people.filter((p) => p.leave).length,
    },
    free: { PASTER: free("PASTER"), HELPER: free("HELPER"), DRIVER: free("DRIVER") },
    busy: people.filter((p) => p.jobs.length > 0),
    // Everyone on leave; those also on a job that day were booked before the leave.
    on_leave: people.filter((p) => p.leave),
    jobs: jobs.map((j) => jobFor(viewer, j)),
  };
}

export const dailyBoard = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await boardFor(MANAGER, req.query.date));
  } catch (err) {
    return sendError(res, err);
  }
};

/** The weekly grid (the old WAS sheet): one row per person, one cell per day. */
async function gridFor(viewer: Viewer, query: Request["query"]) {
  const from = dayQuery.safeParse(query.from).success ? String(query.from) : addDays(todayIST(), -1);
  const days = Math.min(Math.max(parseInt(String(query.days ?? "7"), 10) || 7, 1), 31);
  const to = addDays(from, days - 1);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  // Field staff: only their own row, their own jobs and their own leave.
  const self = viewer.role === "field" ? viewer.userId : null;

  const [staff, jobs, leave] = await Promise.all([
    prisma.user.findMany({
      where: self ? { id: self } : { ...withAnyRole(FIELD_ROLES), is_active: true, deleted_at: null },
      select: staffSelect,
      orderBy: { name: "asc" },
    }),
    prisma.workJob.findMany({
      where: {
        status: { not: "CANCELLED" },
        start_date: { lte: parseDay(to) },
        end_date: { gte: parseDay(from) },
        ...(self ? { members: { some: { user_id: self } } } : {}),
      },
      include: {
        csmCode: { select: { code: true, user: { select: { id: true, name: true } } } },
        csm2Code: { select: { code: true, user: { select: { id: true } } } },
        csmUser: { select: { name: true } },
        order: { select: { order_no: true, client_name: true, creator_name: true } },
        area: { select: { name: true } },
        // A field person is never sent who else is on their jobs.
        members: {
          where: self ? { user_id: self } : undefined,
          select: { user_id: true, slot_role: true, user: { select: { name: true } } },
          orderBy: { user: { name: "asc" } },
        },
      },
    }),
    prisma.leaveRecord.findMany({
      where: {
        cancelled_at: null,
        status: "APPROVED",
        from_date: { lte: parseDay(to) },
        to_date: { gte: parseDay(from) },
        ...(self ? { user_id: self } : {}),
      },
    }),
  ]);
  const onLeave = new Set<string>(); // `${user}|${date}`
  for (const l of leave) {
    for (let d = dayKey(l.from_date) < from ? from : dayKey(l.from_date); d <= (dayKey(l.to_date) > to ? to : dayKey(l.to_date)); d = addDays(d, 1)) {
      onLeave.add(`${l.user_id}|${d}`);
    }
  }

  type Cell = { job_id: number; order_no: string | null; label: string; status: WorkJobStatus };
  const cells = new Map<string, Cell[]>(); // `${user}|${date}`
  for (const j of jobs) {
    const s = dayKey(j.start_date) < from ? from : dayKey(j.start_date);
    const e = dayKey(j.end_date) > to ? to : dayKey(j.end_date);
    for (let d = s; d <= e; d = addDays(d, 1)) {
      for (const m of j.members) {
        const key = `${m.user_id}|${d}`;
        const list = cells.get(key) ?? [];
        list.push({ job_id: j.id, order_no: j.order?.order_no ?? null, label: gridLabel(j), status: j.status });
        cells.set(key, list);
      }
    }
  }

  const roleOrder = { PASTER: 0, HELPER: 1, DRIVER: 2 } as Record<string, number>;
  const rows = staff.map(fieldPerson).map(withEmpCode)
    .sort((a, b) => roleOrder[a.role] - roleOrder[b.role] || a.name.localeCompare(b.name))
    .map((s) => ({
      ...s,
      days: dates.map((d) => cells.get(`${s.id}|${d}`) ?? []),
      leave: dates.map((d) => onLeave.has(`${s.id}|${d}`)),
    }));
  const freeCount = (role: string, i: number) => rows.filter((r) => r.role === role && r.days[i].length === 0 && !r.leave[i]).length;

  return {
    from,
    to,
    dates,
    rows,
    // How many others are free says nothing to a field person about their own work.
    free: self ? [] : dates.map((_, i) => ({ PASTER: freeCount("PASTER", i), HELPER: freeCount("HELPER", i), DRIVER: freeCount("DRIVER", i) })),
    // What a cell's box shows, once per job: a person's every day repeats the same job.
    jobs: Object.fromEntries(
      jobs.map((j) => {
        // Field staff see their own work only, so their boxes carry no team.
        const names = (role: string) => (self ? [] : j.members.filter((m) => m.slot_role === role).map((m) => m.user.name));
        return [
          j.id,
          {
            order_no: j.order?.order_no ?? null,
            custom_name: j.custom_name,
            client_name: j.order?.client_name ?? null,
            // The same owner csmUserOf picks: the job's CSM, else its CSM code's person, else the order's CSM.
            csm: j.csmUser?.name ?? j.csmCode?.user?.name ?? j.order?.creator_name ?? null,
            pasters: [...(j.sub_vendor_name ? [`${j.sub_vendor_name} (sub vendor)`] : []), ...names("PASTER")],
            helpers: names("HELPER"),
            drivers: names("DRIVER"),
            place: jobPlace(j),
            locality: j.locality,
            work_details: j.work_details,
            start_date: dayKey(j.start_date),
            end_date: dayKey(j.end_date),
            days: daysBetween(dayKey(j.start_date), dayKey(j.end_date)) + 1,
            status: j.status,
            ...(viewer.role === "csm" ? { mine: isCsmsJob(j, viewer.userId) } : {}),
          },
        ];
      }),
    ),
  };
}

export const weeklyGrid = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await gridFor(MANAGER, req.query));
  } catch (err) {
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// Field staff: their own jobs
// ---------------------------------------------------------------------------

interface StoreContact {
  address: string | null;
  lat: number | null;
  lng: number | null;
  manager_name: string | null;
  manager_phone: string | null;
}
const NO_CONTACT: StoreContact = { address: null, lat: null, lng: null, manager_name: null, manager_phone: null };

/**
 * Where each job's stores are and whom to call there, by order store id, from the Recces linked to
 * the orders (owner, 2026-12-27). A store is matched by its name and area, the newest Recce first;
 * an order of one store with one Recce needs no match.
 */
async function storeContacts(jobs: JobRow[]): Promise<Map<number, StoreContact>> {
  const out = new Map<number, StoreContact>();
  const orderIds = [...new Set(jobs.flatMap((j) => (j.order && j.stores.length ? [j.order.id] : [])))];
  if (!orderIds.length) return out;
  const [recces, counts] = await Promise.all([
    prisma.recce.findMany({
      where: { order_id: { in: orderIds }, status: "SUBMITTED" },
      orderBy: { submitted_at: "desc" },
      select: { order_id: true, store_name: true, area_name: true, address: true, lat: true, lng: true, manager_name: true, manager_phone: true },
    }),
    prisma.orderStore.groupBy({ by: ["order_id"], where: { order_id: { in: orderIds } }, _count: { _all: true } }),
  ]);
  const storesOf = new Map(counts.map((c) => [c.order_id, c._count._all]));
  for (const j of jobs) {
    if (!j.order) continue;
    const linked = recces.filter((r) => r.order_id === j.order!.id);
    for (const { orderStore: s } of j.stores) {
      const r =
        linked.find((x) => nameKey(x.store_name) === nameKey(s.store_name) && nameKey(x.area_name) === nameKey(s.location)) ??
        (linked.length === 1 && storesOf.get(j.order.id) === 1 ? linked[0] : undefined);
      if (r) out.set(s.id, { address: r.address, lat: r.lat, lng: r.lng, manager_name: r.manager_name, manager_phone: r.manager_phone });
    }
  }
  return out;
}

/** A Paster / Helper / Driver's own jobs: everything not cancelled from two weeks back on. */
export const myJobs = async (req: Request, res: Response) => {
  try {
    // ?done=1: the person's Completed page, every job they finished, the newest first (2026-12-25).
    const done = req.query.done === "1";
    const since = parseDay(addDays(todayIST(), -14));
    const jobs = await prisma.workJob.findMany({
      where: { members: { some: { user_id: req.user!.id } }, ...(done ? { status: "COMPLETED" as const } : { status: { not: "CANCELLED" as const }, OR: [{ end_date: { gte: since } }, { photos: { some: { state: "RETAKE" as const, checked_at: { gte: since } } } }] }) },
      include: jobInclude,
      ...(done ? { take: 300 } : {}),
      // Route Plan stops (D19) in visit order within the day.
      orderBy: done ? [{ completed_at: "desc" }, { id: "desc" }] : [{ start_date: "asc" }, { route_seq: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    });
    // Field staff see who to call and where to go, never order amounts.
    const csmIds = [...new Set(jobs.map((j) => csmUserOf(j)).filter(Boolean) as number[])];
    const csms = await prisma.user.findMany({ where: { id: { in: csmIds } }, select: { id: true, name: true, phone: true } });
    const csmById = new Map(csms.map((c) => [c.id, c]));
    const contacts = await storeContacts(jobs);
    const retakes = done ? new Map<number, number>() : await openRetakes(jobs.map((j) => j.id));
    return res.status(200).json({
      today: todayIST(),
      jobs: jobs.map((j) => {
        const s = serializeJob(j);
        const csmId = csmUserOf(j);
        return {
          ...s,
          photo_retakes: retakes.get(j.id) ?? 0,
          stores: s.stores.map((x) => ({ ...x, ...(contacts.get(x.id) ?? NO_CONTACT) })),
          order: j.order ? { id: j.order.id, order_no: j.order.order_no, client_name: j.order.client_name, notes_count: j.order._count.notes } : null,
          csm: csmId ? (csmById.get(csmId) ?? null) : null,
        };
      }),
    });
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * A Paster / Helper / Driver's Weekly Grid: their own row only, the jobs they are on and their
 * own leave. Read-only; starting and completing stay on My Work.
 */
export const myWeeklyGrid = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await gridFor({ role: "field", userId: req.user!.id }, req.query));
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * A Paster / Helper / Driver marks their own job started (from its start date on) or
 * completed (once started). Anything else — hold, cancel, reopen — stays with managers.
 * Someone not on the job gets a 404, so job ids cannot be probed.
 */
export const myJobStatus = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const parsed = myJobStatusSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { status, note } = parsed.data;
    const me = req.user!.id;

    // Hold / Cancel / Reject: the team member asks, the job waits on hold, the OM decides.
    if (status === "HOLD" || status === "CANCELLED" || status === "REJECTED") {
      const asked = await withAudit(me, async (tx) => {
        await lockRows(tx, "WorkJob", [id]);
        const current = await tx.workJob.findFirst({ where: { id, members: { some: { user_id: me } } } });
        if (!current) throw new HttpError(404, "Job not found");
        if (current.status !== "ASSIGNED" && current.status !== "STARTED" && !(current.status === "HOLD" && !current.field_flag)) {
          throw new HttpError(400, `This job is ${current.status.toLowerCase()}, so it cannot be changed from here.`);
        }
        return tx.workJob.update({
          where: { id },
          data: { status: "HOLD", field_flag: status, field_flag_reason: note!.trim(), field_flag_at: new Date(), field_flag_by: me },
          include: jobInclude,
        });
      });
      const who = asked.members.find((m) => m.user_id === me)?.user.name ?? "A team member";
      const word = status === "HOLD" ? "put on hold" : status === "CANCELLED" ? "asked to cancel" : "rejected";
      const title = `Job${onOrder(asked)} ${word} by ${who}`;
      const body = `${jobSummary(asked)}. Reason: ${note}. The Production Manager decides what happens next.`;
      await notifyRole("OPERATION_MANAGER", title, body, "warning", asked.order?.id ?? null, jobLink(asked), asked.branch_id).catch(() => {});
      const tell = [...new Set([csmUserOf(asked), asked.created_by].filter((u): u is number => !!u && u !== me))];
      await Promise.all(tell.map((u) => notifyUser(u, title, body, "warning", asked.order?.id ?? null, jobLink(asked)).catch(() => {})));
      return res.status(200).json(serializeJob(asked));
    }

    const job = await withAudit(me, async (tx) => {
      await lockRows(tx, "WorkJob", [id]);
      const current = await tx.workJob.findFirst({ where: { id, members: { some: { user_id: me } } } });
      if (!current) throw new HttpError(404, "Job not found");
      const now = new Date();
      if (status === "STARTED") {
        if (current.status !== "ASSIGNED") throw new HttpError(400, `This job is ${current.status.toLowerCase()}, so it cannot be started.`);
        if (dayKey(current.start_date) > todayIST()) {
          throw new HttpError(400, `This job starts on ${dayKey(current.start_date)}. You can mark it started from that day.`);
        }
        return tx.workJob.update({ where: { id }, data: { status, started_at: current.started_at ?? now, started_by: me }, include: jobInclude });
      }
      if (current.status !== "STARTED") {
        throw new HttpError(400, current.status === "ASSIGNED" ? "Mark the job started first." : `This job is ${current.status.toLowerCase()}, so it cannot be completed.`);
      }
      // Before and after photos of every store, or a word on why there are none (owner, 2026-12-30).
      const lacking = current.order_id ? await missingPhotos(tx, { id, order_id: current.order_id }) : [];
      if (lacking.length && (note ?? "").length < 3) {
        throw new HttpError(409, `Photos are missing for ${lacking.slice(0, 5).join(", ")}${lacking.length > 5 ? ` and ${lacking.length - 5} more stores` : ""}. Add them, or write in the note why there are none.`);
      }
      return tx.workJob.update({
        where: { id },
        data: { status, completed_at: now, completed_by: me, completion_note: note || null },
        include: jobInclude,
      });
    });

    // The CSM and whoever assigned the job hear about it; the order link is for them.
    const who = job.members.find((m) => m.user_id === me)?.user.name ?? "A team member";
    const title = `Job${onOrder(job)} ${status === "STARTED" ? "started" : "completed"} by ${who}`;
    const toCheck = status === "COMPLETED" ? await prisma.jobPhoto.count({ where: { job_id: job.id, state: "WAITING" } }) : 0;
    const body = `${jobSummary(job)}${status === "COMPLETED" && note ? ` — "${note}"` : ""}${toCheck ? ` ${toCheck} ${toCheck === 1 ? "photo waits" : "photos wait"} for the CSM's check before the client sees ${toCheck === 1 ? "it" : "them"}.` : ""}`;
    const tell = [...new Set([csmUserOf(job), job.created_by].filter((u): u is number => !!u && u !== me))];
    await Promise.all(tell.map((u) => notifyUser(u, title, body, status === "COMPLETED" ? "success" : "info", job.order?.id ?? null, jobLink(job)).catch(() => {})));
    await queueWhatsAppAfter(
      "JOB_UPDATE",
      tell,
      [orderVar(job), workVar(job), status === "STARTED" ? "started" : "completed", `Marked by ${who}${status === "COMPLETED" && note ? `: ${note}` : ""}`],
      jobRef(job),
    );

    return res.status(200).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// CSMs: every job to read, their own to update
// ---------------------------------------------------------------------------

/** A CSM's own jobs (Q10), as a database filter: the same rule as isCsmsJob. */
export const csmJobsWhere = (userId: number): Prisma.WorkJobWhereInput => ({
  OR: [{ csm_user_id: csmFilter(userId) }, { csmCode: { user_id: csmFilter(userId) } }, { csm2Code: { user_id: csmFilter(userId) } }],
});

/** Sub vendor jobs this CSM may start and complete: their own, and any on an order they raised. */
const vendorJobsOf = (userId: number): Prisma.WorkJobWhereInput => ({
  AND: [{ sub_vendor_name: { not: null } }, { OR: [csmJobsWhere(userId), { order: { created_by: csmFilter(userId) } }] }],
});

/** The Weekly Grid as a CSM sees it: every CSM's jobs, read-only, his own marked `mine`. */
export const csmWeeklyGrid = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await gridFor({ role: "csm", userId: req.user!.id }, req.query));
  } catch (err) {
    return sendError(res, err);
  }
};

/** The Daily Board as a CSM sees it: every job that day, his own marked; no leave reasons. */
export const csmDailyBoard = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await boardFor({ role: "csm", userId: req.user!.id }, req.query.date));
  } catch (err) {
    return sendError(res, err);
  }
};

/** Any job's details for a CSM to read; `mine` says whether he may update it. */
export const csmJobDetails = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await jobDetailsFor({ role: "csm", userId: req.user!.id }, parseId(req.params.id)));
  } catch (err) {
    return sendError(res, err);
  }
};

/** A CSM's own jobs: everything not cancelled from two weeks back on. */
export const csmJobs = async (req: Request, res: Response) => {
  try {
    const jobs = await prisma.workJob.findMany({
      where: { AND: [{ OR: [csmJobsWhere(req.user!.id), vendorJobsOf(req.user!.id)] }, { status: { not: "CANCELLED" }, end_date: { gte: parseDay(addDays(todayIST(), -14)) } }] },
      include: jobInclude,
      orderBy: [{ start_date: "asc" }, { id: "asc" }],
    });
    return res.status(200).json({ jobs: jobs.map((j) => ({ ...serializeJob(j), mine: isCsmsJob(j, req.user!.id) })) });
  } catch (err) {
    return sendError(res, err);
  }
};

/** The CSM's own orders, to link a job to. */
export const csmOrderOptions = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim().slice(0, 60);
    const orders = await prisma.order.findMany({
      where: {
        created_by: req.user!.id,
        cancelled_at: null,
        ...(q ? { OR: [{ order_no: { contains: q, mode: "insensitive" } }, { client_name: { contains: q, mode: "insensitive" } }, { client_name: { in: await clientsByShortName(q) } }] } : {}),
      },
      select: { id: true, order_no: true, client_name: true },
      orderBy: { id: "desc" },
      take: 20,
    });
    return res.status(200).json({ orders });
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * A CSM adds his own job's work details, or links it to one of his own orders. The team,
 * dates and location stay with the Operation Manager. Any job that is not his gets a 404,
 * as before, though he can read every job from the grid and the board.
 */
export const updateCsmJob = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const parsed = csmJobSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { work_details, order_id } = parsed.data;
    const me = req.user!.id;

    const { job, detailsChanged } = await withAudit(me, async (tx) => {
      await lockRows(tx, "WorkJob", [id]);
      const current = await tx.workJob.findFirst({ where: { AND: [{ id }, csmJobsWhere(me)] } });
      if (!current) throw new HttpError(404, "Job not found");
      if (!EDITABLE_STATUSES.includes(current.status)) {
        throw new HttpError(400, `A ${current.status.toLowerCase()} job cannot be edited.`);
      }
      const data: Prisma.WorkJobUncheckedUpdateInput = {};
      if (work_details !== undefined) data.work_details = work_details || null;
      if (order_id !== undefined && order_id !== current.order_id) {
        const order = await tx.order.findFirst({ where: { id: order_id, created_by: csmFilter(me) }, select: { id: true } });
        if (!order) throw new HttpError(400, "Pick one of your own orders.");
        await assertNotCancelled(tx, order.id);
        await assertOrderCanChange(tx, id, current.order_id, order.id);
        data.order_id = order.id;
        // The stores covered belonged to the old order.
        await tx.workJobStore.deleteMany({ where: { job_id: id } });
      }
      const job = await tx.workJob.update({ where: { id }, data, include: jobInclude });
      return { job, detailsChanged: work_details !== undefined && (work_details || null) !== current.work_details };
    });

    if (detailsChanged) {
      await notifyPeople(job.members.map((m) => m.user_id), `Work details updated${onOrder(job)}`, jobSummary(job), "info", jobLink(job));
    }
    return res.status(200).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

// ---------------------------------------------------------------------------
// Send back: the CSM sends the team back to a completed job (rework)
// ---------------------------------------------------------------------------

/**
 * POST /api/csm-jobs/:id/send-back and /api/work-jobs/:id/send-back — a completed job goes
 * back to Assigned for the same team on a new day, with the reason. The job's CSM may do it
 * on their own jobs; the OM and admins on any. The team and the OM are told.
 */
export const sendBackJob = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const parsed = sendBackJobSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const user = req.user!;
    const day = parsed.data.date ?? todayIST();
    if (day < todayIST()) return res.status(400).json({ message: "Pick today or a later day." });

    const job = await withAudit(user.id, async (tx) => {
      await lockRows(tx, "WorkJob", [id]);
      const current = await tx.workJob.findUnique({ where: { id }, include: jobInclude });
      if (!current) throw new HttpError(404, "Job not found");
      if (user.role === "CSM" && !isCsmsJob(current as any, user.id)) throw new HttpError(403, "Only the job's CSM can send the team back.");
      if (current.status !== "COMPLETED") throw new HttpError(400, "Only a completed job can be sent back.");
      await assertNotCancelled(tx, current.order_id);
      const members = current.members.map((m) => m.user_id);
      if (!current.allow_double_booking && members.length) {
        const conflicts = await findConflicts(tx, { userIds: members, start: day, end: day, excludeJobId: id });
        if (conflicts.length) throw new HttpError(409, "Someone on this team is booked elsewhere that day. Pick another day.", { conflicts });
      }
      await tx.workJobMember.updateMany({
        where: { job_id: id },
        data: { start_date: parseDay(day), end_date: parseDay(day), blocks_calendar: !current.allow_double_booking },
      });
      return tx.workJob.update({
        where: { id },
        data: {
          status: "ASSIGNED",
          start_date: parseDay(day),
          end_date: parseDay(day),
          completed_at: null,
          completed_by: null,
          completion_note: null,
          sent_back_reason: parsed.data.reason,
          sent_back_at: new Date(),
          sent_back_by: user.id,
          sent_back_count: { increment: 1 },
        },
        include: jobInclude,
      });
    });

    const title = `Sent back to the job${onOrder(job)}`;
    const body = `${jobSummary(job)}. Go back on ${day}. Reason: ${parsed.data.reason}`;
    await notifyPeople(job.members.map((m) => m.user_id), title, body, "warning", jobLink(job));
    await notifyRole("OPERATION_MANAGER", `${user.name} sent the team back${onOrder(job)}`, body, "warning", job.order?.id ?? null, jobLink(job), job.branch_id).catch(() => {});
    return res.status(200).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};
