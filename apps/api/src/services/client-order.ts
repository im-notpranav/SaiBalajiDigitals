/**
 * What the client and our side share on one order (owner, 2026-12-30): our news, the client's
 * rating with our reply, and the before and after photos of each store. The field team takes the
 * photos, and the client sees one only after the CSM shows it.
 */
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import type { JobPhotoKind, Prisma } from "@prisma/client";
import { HttpError } from "../controllers/work-jobs.controller";
import { objectStore } from "../utils/object-store";
import { prisma } from "../utils/prisma";
import { jpegSize } from "../utils/recce";
import { notifyUser } from "./notifications.service";

/** Photos of one kind a store may hold, the ones asked for again aside. */
export const MAX_JOB_PHOTOS = 5;
export const PHOTO_LIMIT = 5 * 1024 * 1024;

/** The logins of a client that can still sign in. */
export const clientLogins = async (clientId: number | null) =>
  clientId ? (await prisma.user.findMany({ where: { role: "CLIENT", client_id: clientId, is_active: true, deleted_at: null }, select: { id: true } })).map((u) => u.id) : [];

/** Tells the client's logins about one of their orders. A failed alert never undoes the step it follows. */
export async function tellOrderClient(order: { id: number; client_id: number | null }, title: string, body: string, kind = "info") {
  const who = await clientLogins(order.client_id).catch(() => []);
  await Promise.all(who.map((id) => notifyUser(id, title, body, kind, order.id, `order/${order.id}`).catch(() => undefined)));
}

/** Every store is up, so the client may rate the work. */
export const isFinished = (o: { status: string; cancelled_at: Date | null; stores: { installed_at: Date | null }[] }) =>
  !o.cancelled_at && ((o.status !== "Active" && o.status !== "Pending") || (o.stores.length > 0 && o.stores.every((s) => s.installed_at)));

/* ------------------------------------------------------------------ photos */

export const photoPick = { id: true, order_store_id: true, job_id: true, kind: true, state: true, retake_reason: true, checked_at: true, taken_by: true, taken_name: true, created_at: true } as const;
type Photo = Prisma.JobPhotoGetPayload<{ select: typeof photoPick }>;

/** A photo asked for again, once a newer one of the same store and kind has come. */
export const isReplaced = (p: Photo, all: Photo[]) =>
  p.state === "RETAKE" && all.some((x) => x.id !== p.id && x.order_store_id === p.order_store_id && x.kind === p.kind && !!p.checked_at && x.created_at > p.checked_at);
/** The photos still in play: a replaced one is kept, but nobody needs to look at it. */
export const current = (all: Photo[]) => all.filter((p) => !isReplaced(p, all));

export const kindWord = (k: JobPhotoKind) => (k === "BEFORE" ? "before" : "after");

/** Which store and which kind an upload is for: ?store=12&kind=AFTER. */
export function photoTarget(req: Request) {
  const store = Number(req.query.store);
  const kind = String(req.query.kind);
  if (!Number.isInteger(store) || store < 1 || (kind !== "BEFORE" && kind !== "AFTER")) throw new HttpError(400, "Pick the store, and before or after.");
  const data = req.body as Buffer;
  if (!Buffer.isBuffer(data) || !data.length || !jpegSize(data)) throw new HttpError(400, "The photo could not be read. Try another one.");
  return { store, kind: kind as JobPhotoKind, data };
}

/** Saves the bytes, then the row under the store's lock, so two uploads cannot pass the limit together. */
export async function savePhoto(
  data: Buffer,
  row: Pick<Prisma.JobPhotoUncheckedCreateInput, "job_id" | "state" | "checked_by" | "checked_at" | "taken_by" | "taken_name"> & { order_id: number; order_store_id: number; kind: JobPhotoKind },
) {
  let key: string | null = null;
  try {
    if (objectStore) {
      const at = `job-photos/${row.order_id}/${randomUUID()}.jpg`;
      await objectStore.put(at, data, "image/jpeg");
      key = at;
    }
    return await prisma.$transaction(async (tx) => {
      const [store] = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "OrderStore" WHERE id = ${row.order_store_id} AND order_id = ${row.order_id} FOR UPDATE`;
      if (!store) throw new HttpError(404, "That store is not on this order.");
      const held = await tx.jobPhoto.count({ where: { order_store_id: row.order_store_id, kind: row.kind, state: { not: "RETAKE" } } });
      if (held >= MAX_JOB_PHOTOS) throw new HttpError(409, `This store already has ${MAX_JOB_PHOTOS} ${kindWord(row.kind)} photos.`);
      return tx.jobPhoto.create({ data: { ...row, storage: key ? "r2" : "db", storage_key: key, data: key ? null : data, size_bytes: data.length }, select: photoPick });
    });
  } catch (err) {
    // Stored but not saved: nothing points at the file.
    if (key && objectStore && !(await prisma.jobPhoto.count({ where: { storage_key: key } }).catch(() => 1))) await objectStore.remove(key).catch(() => undefined);
    throw err;
  }
}

/** The bytes of the one photo `where` allows, or null. */
export async function readPhoto(where: Prisma.JobPhotoWhereInput): Promise<Buffer | null> {
  const p = await prisma.jobPhoto.findFirst({ where, select: { storage: true, storage_key: true, data: true } });
  if (!p) return null;
  if (p.storage === "r2") return p.storage_key && objectStore ? objectStore.get(p.storage_key) : null;
  return p.data ? Buffer.from(p.data) : null;
}

/** Removes the one photo `where` allows; false when there is none. */
export async function removePhoto(where: Prisma.JobPhotoWhereInput): Promise<boolean> {
  const p = await prisma.jobPhoto.findFirst({ where, select: { id: true, storage_key: true } });
  if (!p || !(await prisma.jobPhoto.deleteMany({ where: { AND: [where, { id: p.id }] } })).count) return false;
  if (p.storage_key && objectStore) await objectStore.remove(p.storage_key).catch((err) => console.error(`[job photos] could not delete ${p.storage_key}:`, err));
  return true;
}

/** How many new photos the CSM still waits for, by field job. */
export async function openRetakes(jobIds: number[]): Promise<Map<number, number>> {
  const asked = await prisma.jobPhoto.findMany({ where: { job_id: { in: jobIds }, state: "RETAKE" }, select: photoPick });
  const all = asked.length ? await prisma.jobPhoto.findMany({ where: { order_store_id: { in: asked.map((p) => p.order_store_id) } }, select: photoPick }) : [];
  const out = new Map<number, number>();
  for (const p of asked) if (!isReplaced(p, all)) out.set(p.job_id!, (out.get(p.job_id!) ?? 0) + 1);
  return out;
}

/** The stores a field job covers: the ones picked, or the whole order when none is. */
export const jobStores = (db: Prisma.TransactionClient, job: { id: number; order_id: number }) =>
  db.orderStore.findMany({
    where: { order_id: job.order_id, OR: [{ workJobs: { some: { job_id: job.id } } }, { order: { workJobs: { some: { id: job.id, stores: { none: {} } } } } }] },
    select: { id: true, s_no: true, store_name: true, location: true },
    orderBy: { s_no: "asc" },
  });

/** The photos a job still lacks, in words: "Kompally (before, after)". */
export async function missingPhotos(db: Prisma.TransactionClient, job: { id: number; order_id: number }): Promise<string[]> {
  const stores = await jobStores(db, job);
  const have = await db.jobPhoto.findMany({ where: { order_store_id: { in: stores.map((s) => s.id) }, state: { not: "RETAKE" } }, select: { order_store_id: true, kind: true } });
  return stores.flatMap((s) => {
    const lacks = (["BEFORE", "AFTER"] as const).filter((k) => !have.some((p) => p.order_store_id === s.id && p.kind === k));
    return lacks.length ? [`${s.store_name} (${lacks.map(kindWord).join(", ")})`] : [];
  });
}
