import { localityOf } from "../utils/base-city";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { fieldPerson } from "../utils/roles";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { customJobRequestSchema } from "../utils/validators";
import { addDays, dayKey, lockRows, parseDay, todayIST } from "../utils/work-allocation";
import { notifyRole, notifyUser, sentence } from "../services/notifications.service";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { announceNewJob, HttpError, listedArea, parseId, saveNewJob, sendError, serializeJob, withAudit } from "./work-jobs.controller";

/**
 * Custom jobs that field staff ask for (owner, 2026-12-27): a store name and an area, work details if
 * they like, and no order. The Production Manager approves, with the Admin as backup. The approval
 * makes the job with the person on its team; nothing can be started before it.
 */
const include = {
  user: { select: { id: true, name: true, role: true, extra_roles: true, phone: true, branch_id: true } },
  area: { select: { id: true, name: true, base_branch_id: true } },
  decider: { select: { id: true, name: true } },
} satisfies Prisma.CustomJobRequestInclude;

const out = ({ user, work_date, area, ...r }: Prisma.CustomJobRequestGetPayload<{ include: typeof include }>) => ({
  ...r,
  area: { id: area.id, name: area.name, locality: localityOf(area, user.branch_id) },
  work_date: dayKey(work_date),
  user: fieldPerson(user),
});

/** GET /api/my/custom-jobs: the person's own, the newest first. */
export const myCustomJobs = async (req: Request, res: Response) => {
  try {
    const rows = await prisma.customJobRequest.findMany({ where: { user_id: req.user!.id }, include, orderBy: { id: "desc" }, take: 30 });
    return res.json({ requests: await markReturned("custom_job", rows.map(out)) });
  } catch (err) {
    return sendError(res, err);
  }
};

/** GET /api/my/areas: the names a request may pick from. */
export const areaNames = async (_req: Request, res: Response) => {
  try {
    const areas = await prisma.area.findMany({ where: { is_active: true }, select: { name: true }, orderBy: { name: "asc" } });
    return res.json({ areas: areas.map((a) => a.name) });
  } catch (err) {
    return sendError(res, err);
  }
};

/** POST /api/my/custom-jobs */
export const requestCustomJob = async (req: Request, res: Response) => {
  try {
    const parsed = customJobRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { name, area_name, work_details, work_date } = parsed.data;
    if (work_date < todayIST()) throw new HttpError(400, "Pick today or a later day.");
    if (work_date > addDays(todayIST(), 60)) throw new HttpError(400, "Pick a day within the next 60 days.");
    const area = await listedArea(prisma, area_name);
    const row = await prisma.$transaction(async (tx) => {
      const made = await tx.customJobRequest.create({
        data: { user_id: req.user!.id, name, area_id: area.id, work_details: work_details || null, work_date: parseDay(work_date) },
        include,
      });
      await resolveReturn(tx, req, "custom_job", made.id);
      return made;
    });
    await notifyRole("OPERATION_MANAGER", "Custom job to approve", `${row.user.name} asks for a job at ${name}, ${area.name}.${work_details ? ` ${sentence(work_details)}` : ""}`, "info", null, `custom-jobs/${row.id}`).catch(() => {});
    return res.status(201).json(out(row));
  } catch (err) {
    if (returnFailed(res, err)) return;
    return sendError(res, err);
  }
};

/** GET /api/custom-jobs: those waiting first, then the latest decided. */
export const listCustomJobs = async (_req: Request, res: Response) => {
  try {
    const [waiting, decided] = await Promise.all([
      prisma.customJobRequest.findMany({ where: { status: "PENDING" }, include, orderBy: { id: "asc" } }),
      prisma.customJobRequest.findMany({ where: { status: { not: "PENDING" } }, include, orderBy: { decided_at: "desc" }, take: 50 }),
    ]);
    return res.json({ waiting: waiting.map(out), decided: await markReturned("custom_job", decided.map(out)) });
  } catch (err) {
    return sendError(res, err);
  }
};

async function pending(tx: Prisma.TransactionClient, id: number, me: number) {
  await lockRows(tx, "CustomJobRequest", [id]);
  const r = await tx.customJobRequest.findUnique({ where: { id }, include });
  if (!r) throw new HttpError(404, "Request not found");
  if (r.status !== "PENDING") throw new HttpError(409, `This request was already ${r.status.toLowerCase()}.`);
  if (r.user_id === me) throw new HttpError(403, "Someone else must decide your own request.");
  return r;
}

/** POST /api/custom-jobs/:id/approve: as asked, or with the job form's values in the body. */
export const approveCustomJob = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const me = req.user!.id;
    const edited = req.body && Object.keys(req.body).length > 0 ? req.body : null;
    const { job, userId } = await withAudit(me, async (tx) => {
      const r = await pending(tx, id, me);
      const body = edited ?? {
        custom_name: r.name,
        area_name: r.area.name,
        locality: localityOf(r.area, r.user.branch_id),
        start_date: dayKey(r.work_date),
        work_details: r.work_details,
        member_ids: [r.user_id],
      };
      if (!body.custom_name) throw new HttpError(400, "Write the store name.");
      const job = await saveNewJob(tx, body, me);
      await tx.customJobRequest.update({ where: { id }, data: { status: "APPROVED", decided_by: me, decided_at: new Date(), work_job_id: job.id } });
      return { job, userId: r.user_id };
    });
    await notifyUser(userId, "Custom job approved", `Your job at ${job.custom_name} is approved.${job.members.some((m) => m.user_id === userId) ? " It is in My Work." : " Another team will do it."}`, "success", null, `job/${job.id}`).catch(() => {});
    await announceNewJob(job);
    return res.status(201).json(serializeJob(job));
  } catch (err) {
    return sendError(res, err);
  }
};

/** POST /api/custom-jobs/:id/reject {reason, send_back?} */
export const rejectCustomJob = async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) : "";
    if (reason.length < 3) throw new HttpError(400, "Give a reason for rejecting.");
    const { row, back } = await withAudit(req.user!.id, async (tx) => {
      await pending(tx, id, req.user!.id);
      const row = await tx.customJobRequest.update({ where: { id }, data: { status: "REJECTED", decided_by: req.user!.id, decided_at: new Date(), reject_reason: reason }, include });
      const back = sendsBack(req) ? await recordReturn(tx, { source: "custom_job", ref_id: id, note: reason, returned_by: req.user!.id, user_id: row.user_id }) : null;
      return { row, back };
    });
    if (back) await tellSentBack(back, req.user!, `custom job at ${row.name}`);
    else await notifyUser(row.user_id, "Custom job rejected", `Your job at ${row.name} was rejected. Reason: ${sentence(reason)}`, "warning", null, "custom-jobs").catch(() => {});
    return res.json(out(row));
  } catch (err) {
    if (returnFailed(res, err)) return;
    return sendError(res, err);
  }
};
