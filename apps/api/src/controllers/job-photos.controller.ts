/** Before and after photos the field team takes on its own jobs (owner, 2026-12-30). */
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { current, jobStores, photoTarget, photoPick, readPhoto, removePhoto, savePhoto } from "../services/client-order";
import { prisma } from "../utils/prisma";
import { HttpError, sendError } from "./work-jobs.controller";

const idOf = (v: unknown) => {
  const id = Number(v);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "Invalid number.");
  return id;
};
/** Someone not on the job gets a 404, so job ids cannot be probed. */
async function myJob(req: Request) {
  const job = await prisma.workJob.findFirst({ where: { id: idOf(req.params.id), order_id: { not: null }, members: { some: { user_id: req.user!.id } } }, select: { id: true, status: true, order_id: true } });
  if (!job) throw new HttpError(404, "Job not found");
  return { ...job, order_id: job.order_id! };
}

async function photosOf(req: Request) {
  const job = await myJob(req);
  const stores = await jobStores(prisma, job);
  const photos = current(await prisma.jobPhoto.findMany({ where: { order_store_id: { in: stores.map((s) => s.id) } }, select: photoPick, orderBy: { id: "asc" } }));
  return {
    can_add: job.status === "STARTED" || job.status === "COMPLETED",
    stores: stores.map((s) => ({
      ...s,
      photos: photos
        .filter((p) => p.order_store_id === s.id)
        .map((p) => ({ id: p.id, kind: p.kind, state: p.state, retake_reason: p.retake_reason, can_remove: p.taken_by === req.user!.id && p.state === "WAITING" })),
    })),
  };
}

const run = (work: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    await work(req, res);
  } catch (err) {
    sendError(res, err);
  }
};

export const myJobPhotos = run(async (req, res) => res.json(await photosOf(req)));

/** POST /api/my/work-jobs/:id/photos?store=&kind= with the JPEG as the body. */
export const addMyJobPhoto = run(async (req, res) => {
  const { store, kind, data } = photoTarget(req);
  const job = await myJob(req);
  if (job.status !== "STARTED" && job.status !== "COMPLETED") throw new HttpError(409, job.status === "ASSIGNED" ? "Start the job first." : "This job is on hold or cancelled.");
  if (!(await jobStores(prisma, job)).some((s) => s.id === store)) throw new HttpError(404, "That store is not on this job.");
  await savePhoto(data, { order_id: job.order_id, order_store_id: store, kind, job_id: job.id, taken_by: req.user!.id, taken_name: req.user!.name });
  return res.status(201).json(await photosOf(req));
});

export const myJobPhoto = run(async (req, res) => {
  const job = await myJob(req);
  const data = await readPhoto({ id: idOf(req.params.photoId), order_store_id: { in: (await jobStores(prisma, job)).map((s) => s.id) } });
  if (!data) throw new HttpError(404, "Photo not found.");
  return sendJpeg(res, data);
});

/** Their own photo, until the CSM has looked at it. */
export const removeMyJobPhoto = run(async (req, res) => {
  const job = await myJob(req);
  const own: Prisma.JobPhotoWhereInput = { id: idOf(req.params.photoId), order_id: job.order_id, taken_by: req.user!.id, state: "WAITING" };
  if (!(await removePhoto(own))) throw new HttpError(409, "Only your own photo can be removed, before the CSM has checked it.");
  return res.json(await photosOf(req));
});

export function sendJpeg(res: Response, data: Buffer) {
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=86400");
  return res.send(data);
}
