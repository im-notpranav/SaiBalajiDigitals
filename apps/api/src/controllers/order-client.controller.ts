/**
 * The client's side of an order, as our office works it (owner, 2026-12-30): news for the client,
 * the reply to their rating, and the check of the field team's photos before the client sees them.
 * Every CSM may read it, as they may the order; the order's or client's own CSM and the Admin change it.
 */
import type { Request, Response } from "express";
import { z } from "zod";
import { clientLogins, current, kindWord, photoPick, photoTarget, readPhoto, removePhoto, savePhoto, tellOrderClient } from "../services/client-order";
import { notifyUser } from "../services/notifications.service";
import { prisma } from "../utils/prisma";
import { csmBillScope } from "./billing.controller";
import { sendJpeg } from "./job-photos.controller";
import { HttpError, sendError } from "./work-jobs.controller";

const idOf = (v: unknown) => {
  const id = Number(v);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "Invalid number.");
  return id;
};
const read = <S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> => {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid details.");
  return parsed.data;
};
const run = (work: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    await work(req, res);
  } catch (err) {
    sendError(res, err);
  }
};

const mayEdit = async (user: NonNullable<Request["user"]>, orderId: number) =>
  user.view_only ? false : user.role === "ADMIN" ? true : user.role === "CSM" ? (await prisma.order.count({ where: { AND: [{ id: orderId }, await csmBillScope(user.id)] } })) > 0 : false;

async function editable(req: Request) {
  const order = await prisma.order.findFirst({ where: { id: idOf(req.params.id), is_general: false }, select: { id: true, order_no: true, client_id: true } });
  if (!order) throw new HttpError(404, "Order not found.");
  if (!(await mayEdit(req.user!, order.id))) throw new HttpError(403, "Only this order's CSM or the Admin can do this.");
  return order;
}

/** Recces on the order whose photos are still kept (they go 60 days after submit). */
const recceWhere = { status: "SUBMITTED", purged_at: null, shots: { some: {} } } as const;

async function sideOf(req: Request) {
  const id = idOf(req.params.id);
  const o = await prisma.order.findFirst({
    where: { id, is_general: false },
    select: {
      id: true,
      client_id: true,
      clientUpdates: { orderBy: { id: "desc" }, select: { id: true, body: true, author_name: true, created_at: true } },
      feedback: { select: { rating: true, comment: true, given_name: true, updated_at: true, created_at: true, reply: true, reply_name: true, replied_at: true } },
      stores: { orderBy: { s_no: "asc" }, select: { id: true, s_no: true, store_name: true, location: true } },
      jobPhotos: { orderBy: { id: "asc" }, select: photoPick },
      recces: { where: recceWhere, orderBy: { id: "asc" }, select: { id: true, recce_no: true, store_name: true, area_name: true, client_shown_at: true, shots: { orderBy: { id: "asc" }, select: { id: true, kind: true } } } },
    },
  });
  if (!o) throw new HttpError(404, "Order not found.");
  const photos = current(o.jobPhotos);
  return {
    can_edit: await mayEdit(req.user!, id),
    has_login: (await clientLogins(o.client_id)).length > 0,
    updates: o.clientUpdates,
    feedback: o.feedback,
    stores: o.stores.map((s) => ({
      ...s,
      photos: photos.filter((p) => p.order_store_id === s.id).map((p) => ({ id: p.id, kind: p.kind, state: p.state, retake_reason: p.retake_reason, taken_name: p.taken_name, created_at: p.created_at, by_office: p.job_id === null })),
    })),
    recces: o.recces.map(({ shots, client_shown_at, ...r }) => ({ ...r, shown: !!client_shown_at, photos: shots })),
  };
}
const answer = async (req: Request, res: Response, status = 200) => res.status(status).json(await sideOf(req));

export const orderClientSide = run((req, res) => answer(req, res));

/* ------------------------------------------------------------------ news and the reply */

const short = (s: string) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);

export const addOrderUpdate = run(async (req, res) => {
  const { body } = read(z.object({ body: z.string().trim().min(3, "Write the news first.").max(1000, "Keep it under 1000 characters.") }), req.body);
  const o = await editable(req);
  await prisma.orderUpdate.create({ data: { order_id: o.id, body, author_id: req.user!.id, author_name: req.user!.name } });
  await tellOrderClient(o, `Update on ${o.order_no}`, short(body));
  return answer(req, res, 201);
});

export const removeOrderUpdate = run(async (req, res) => {
  const o = await editable(req);
  const gone = await prisma.orderUpdate.deleteMany({ where: { id: idOf(req.params.updateId), order_id: o.id } });
  if (!gone.count) throw new HttpError(404, "That update is no longer there.");
  return answer(req, res);
});

export const replyToFeedback = run(async (req, res) => {
  const { reply } = read(z.object({ reply: z.string().trim().min(3, "Write the reply first.").max(1000, "Keep it under 1000 characters.") }), req.body);
  const o = await editable(req);
  const saved = await prisma.orderFeedback.updateMany({ where: { order_id: o.id }, data: { reply, replied_by: req.user!.id, reply_name: req.user!.name, replied_at: new Date() } });
  if (!saved.count) throw new HttpError(409, "The client has not rated this order yet.");
  await tellOrderClient(o, `Reply to your rating of ${o.order_no}`, short(reply));
  return answer(req, res);
});

/* ------------------------------------------------------------------ photos */

export const orderPhoto = run(async (req, res) => {
  const data = await readPhoto({ id: idOf(req.params.photoId), order_id: idOf(req.params.id) });
  if (!data) throw new HttpError(404, "Photo not found.");
  return sendJpeg(res, data);
});

/** The office adds one itself, such as for a sub vendor's job. Whoever adds it has looked at it, so the client sees it at once. */
export const addOrderPhoto = run(async (req, res) => {
  const { store, kind, data } = photoTarget(req);
  const o = await editable(req);
  await savePhoto(data, { order_id: o.id, order_store_id: store, kind, state: "SHOWN", checked_by: req.user!.id, checked_at: new Date(), taken_by: req.user!.id, taken_name: req.user!.name });
  return answer(req, res, 201);
});

export const removeOrderPhoto = run(async (req, res) => {
  const o = await editable(req);
  if (!(await removePhoto({ id: idOf(req.params.photoId), order_id: o.id, job_id: null }))) throw new HttpError(409, "Only a photo the office added can be removed. Ask the team for a new one instead.");
  return answer(req, res);
});

/** PUT …/client/photos {ids}: the client sees these from now on, and is told once. */
export const showOrderPhotos = run(async (req, res) => {
  const { ids } = read(z.object({ ids: z.array(z.number().int().positive()).min(1, "Pick a photo.").max(500) }), req.body);
  const o = await editable(req);
  const shown = await prisma.jobPhoto.updateMany({ where: { id: { in: ids }, order_id: o.id, state: "WAITING" }, data: { state: "SHOWN", checked_by: req.user!.id, checked_at: new Date() } });
  if (shown.count) await tellOrderClient(o, `New photos on ${o.order_no}`, `${shown.count} ${shown.count === 1 ? "photo" : "photos"} of the work can be seen on the order.`);
  return answer(req, res);
});

/** Asks the team for a new photo. One already shown is hidden from the client again. */
export const retakeOrderPhoto = run(async (req, res) => {
  const { reason } = read(z.object({ reason: z.string().trim().min(3, "Say what is wrong with the photo.").max(300) }), req.body);
  const o = await editable(req);
  const id = idOf(req.params.photoId);
  const p = await prisma.jobPhoto.findFirst({ where: { id, order_id: o.id }, select: { kind: true, store: { select: { store_name: true } }, job: { select: { id: true, members: { select: { user_id: true } } } } } });
  if (!p) throw new HttpError(404, "Photo not found.");
  if (!p.job) throw new HttpError(409, "The office added this photo. Remove it and add another.");
  const asked = await prisma.jobPhoto.updateMany({ where: { id, state: { not: "RETAKE" } }, data: { state: "RETAKE", retake_reason: reason, checked_by: req.user!.id, checked_at: new Date() } });
  if (asked.count) {
    const { job } = p;
    await Promise.all(job.members.map((m) => notifyUser(m.user_id, `New ${kindWord(p.kind)} photo needed: ${o.order_no}`, `${p.store.store_name}: ${reason}`, "warning", o.id, `job/${job.id}/${o.id}`).catch(() => undefined)));
  }
  return answer(req, res);
});

/** PUT …/client/recces/:recceId {show}: the Recce's photos go to the client together, or are hidden again. */
export const showReccePhotos = run(async (req, res) => {
  const { show } = read(z.object({ show: z.boolean() }), req.body);
  const o = await editable(req);
  const done = await prisma.recce.updateMany({ where: { id: idOf(req.params.recceId), order_id: o.id, ...recceWhere, client_shown_at: show ? null : { not: null } }, data: { client_shown_at: show ? new Date() : null } });
  if (show && done.count) await tellOrderClient(o, `New photos on ${o.order_no}`, "Photos of the store before the work can be seen on the order.");
  return answer(req, res);
});
