import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { objectStore } from "./object-store";
import { detectFileType } from "./payment-files";
import { prisma } from "./prisma";

/**
 * The UPI QR people are paid on (owner, 2026-12-30). A paster, helper or driver has one saved,
 * which they, their CSM, Cost Control or an Admin replace; since 2026-12-31 any employee may. Someone a CSM names has a QR of that one request (`user_id`
 * empty). A QR is never changed or removed: a new one is added and the newest is in use.
 */

export const MAX_QR_BYTES = 2 * 1024 * 1024;
export const MAX_QR_LABEL = "2 MB";

/** What a page needs of a QR. The picture itself is never read with a list. */
export const qrSelect = {
  id: true,
  user_id: true,
  created_at: true,
  creator: { select: { id: true, name: true } },
} satisfies Prisma.PayQrSelect;
export type QrRow = Prisma.PayQrGetPayload<{ select: typeof qrSelect }>;

/** The newest QR of a person, to load along with them. */
export const newestQr = { select: qrSelect, orderBy: { id: "desc" }, take: 1 } satisfies Prisma.User$pay_qrsArgs;

export const qrView = (q: QrRow | null | undefined) =>
  q ? { id: q.id, url: `/pay-qr/${q.id}/image`, updated_at: q.created_at, updated_by: q.creator } : null;

type Db = Prisma.TransactionClient;

export async function savedQrs(db: Db, userIds: number[]): Promise<Map<number, QrRow>> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return new Map();
  const rows = await db.payQr.findMany({ where: { user_id: { in: ids } }, select: qrSelect, orderBy: [{ user_id: "asc" }, { id: "desc" }], distinct: ["user_id"] });
  return new Map(rows.map((r) => [r.user_id!, r]));
}

export type StoredQr = Pick<Prisma.PayQrUncheckedCreateInput, "mime" | "size_bytes" | "storage" | "storage_key" | "data">;

/** Why this file cannot be a QR picture, or null. HEIC and PDF do not show in every browser. */
export function qrProblem(data: Buffer): { status: number; message: string } | null {
  if (data.length > MAX_QR_BYTES) return { status: 413, message: `The QR photo can be up to ${MAX_QR_LABEL}.` };
  const mime = detectFileType(data);
  return mime && /^image\/(jpeg|png|webp)$/.test(mime) ? null : { status: 415, message: "Add the QR as a JPG, PNG or WEBP photo." };
}

/** Puts a checked picture in storage, before the transaction. Returns the columns of its row. */
export async function storeQr(data: Buffer): Promise<StoredQr> {
  const base = { mime: detectFileType(data)!, size_bytes: data.length };
  if (!objectStore) return { ...base, storage: "db", storage_key: null, data };
  const storage_key = `pay-qr/${randomUUID()}`;
  await objectStore.put(storage_key, data, base.mime);
  return { ...base, storage: "r2", storage_key, data: null };
}

/** Undoes `storeQr` when its row was not saved. */
export const discardQr = async (q: StoredQr | null) => {
  if (q?.storage_key) await objectStore?.remove(q.storage_key).catch(() => {});
};

export async function qrBytes(id: number): Promise<Buffer | null> {
  const q = await prisma.payQr.findUnique({ where: { id }, select: { storage_key: true, data: true } });
  if (q?.storage_key) return objectStore ? objectStore.get(q.storage_key) : null;
  return q?.data ? Buffer.from(q.data) : null;
}
