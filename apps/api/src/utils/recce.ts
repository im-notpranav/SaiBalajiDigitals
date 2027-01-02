/**
 * Recce module (owner, 2026-12-12): rules shared by the routes, the report makers and the tests.
 *
 * A paster fills a recce in as a draft, checks everything on the review screen (where every
 * part can still be changed), and submits. After submit nothing changes: the server makes the
 * PDF and PPT and then deletes the photos, so there is nothing left to edit them from.
 */
import { csmFilter } from "./csm-cover";
import { backedBy, openIn, ownedBy } from "./client-owner";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { objectStore } from "./object-store";
import { prisma } from "./prisma";
import { deriveYY } from "./order-sequence";

/* ------------------------------------------------------------------ limits */

export const MAX_WORKS = 40;
/** Photos arrive already shrunk and tagged by the phone (about 300-700 KB). */
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const MAX_PHOTO_LABEL = "4 MB";
/** Recces in one bulk export. */
export const MAX_EXPORT = 100;
/** A merged PDF is made on the spot, recce by recce; keep it to a size that answers in time. */
export const MAX_EXPORT_PDF = 30;

/* ------------------------------------------------------------------ who */

export interface RecceActor {
  id: number;
  role: string;
}

/**
 * The recces this person may open. Pasters see their own and those they are to install (owner,
 * 2026-12-27). A CSM sees submitted recces of the clients they own or back up, of clients nobody
 * owns, and of leads given to them. The Admin (and the Operations Head, who reads as the Admin)
 * sees all.
 */
export function recceScope(a: RecceActor): Prisma.RecceWhereInput {
  if (a.role === "ADMIN") return {};
  if (a.role === "CSM") {
    return {
      status: { not: "DRAFT" },
      OR: [
        { client_id: null, lead_id: null },
        { lead: { csm_user_id: csmFilter(a.id) } },
        { client: openIn() },
        { client: ownedBy(a.id) },
        { client: backedBy(a.id) },
      ],
    };
  }
  return { OR: [{ created_by: a.id }, { install: { members: { some: { user_id: a.id } } } }] };
}

/**
 * The recces that are this CSM's own work: of their leads, and of the clients they own or back up.
 * Of a client nobody owns every CSM may look, but the recce waits on none of them.
 */
export const recceOfCsm = (csmId: number): Prisma.RecceWhereInput => ({
  OR: [{ lead: { csm_user_id: csmFilter(csmId) } }, { client: ownedBy(csmId) }, { client: backedBy(csmId) }],
});

/** Why a recce is closed without an order (owner, 2027-01-02). */
export const CLOSE_REASONS = ["Client Not Interested", "Not Required", "Done Elsewhere", "Other"] as const;

/** Submitted, no order made from it, and not closed: what a CSM still has to turn into an order. */
export const AWAITS_ORDER = { status: "SUBMITTED", order_id: null, closed_at: null } satisfies Prisma.RecceWhereInput;

/* ------------------------------------------------------------------ numbers */

/** The next recce number for this financial year: RCE260001, RCE260002 ... */
export async function nextRecceNo(tx: Prisma.TransactionClient = prisma, now = new Date()): Promise<string> {
  const yy = deriveYY(now);
  const rows = await tx.$queryRaw<{ last_number: number }[]>`
    INSERT INTO "RecceSequence" ("year_code", "last_number") VALUES (${yy}, 1)
    ON CONFLICT ("year_code") DO UPDATE SET "last_number" = "RecceSequence"."last_number" + 1
    RETURNING "last_number"`;
  return `RCE${yy}${String(rows[0].last_number).padStart(4, "0")}`;
}

/* ------------------------------------------------------------------ sizes */

/** SFT = W (in) x H (in) / 144 x Qty, to 2 decimals: the same rule as order lines. */
export const sftOf = (w: number, h: number, qty: number) => Math.round(((w * h) / 144) * qty * 100) / 100;

/** 120 -> "120", 7.5 -> "7.5". */
export const num = (v: number) => String(Math.round(v * 100) / 100);

/* ------------------------------------------------------------------ names */

/** The client's short name, or the first word of its name in capitals. */
/**
 * How a client is named in Recce lists and footers: its short name when one was given, otherwise
 * its whole name (owner, 2026-12-14: never cut to the first word).
 */
export function clientLabel(name: string, short?: string | null): string {
  return short?.trim() || name.trim() || "Client";
}

/** A measurement's own number: the Recce number and its place, e.g. RCE260042-01 (owner, 2026-12-14). */
export function measurementNo(recceNo: string | null | undefined, index: number): string {
  return `${recceNo || "DRAFT"}-${String(index + 1).padStart(2, "0")}`;
}

/** DD-MM-YYYY in India time. */
export function ddmmyyyy(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return `${String(ist.getUTCDate()).padStart(2, "0")}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${ist.getUTCFullYear()}`;
}

/**
 * "RCE260042 Celekt Mobiles Hanumakonda" (no extension): recce number, store and area, with spaces
 * (owner, 2026-12-13: simpler than the old RCE260042_OPPO_Celekt-Mobiles_Hanumakonda_12-12-2026).
 */
export function reportBaseName(
  r: { recce_no: string | null; client_name: string; store_name: string; area_name: string; submitted_at: Date | null },
  _short?: string | null,
): string {
  return [r.recce_no || "DRAFT", r.store_name, r.area_name]
    .map((p) => p.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().replace(/\s+/g, " ").slice(0, 60))
    .filter(Boolean)
    .join(" ");
}

/* ------------------------------------------------------------------ photos */

/**
 * Width and height of a JPEG, from its SOF marker, or null when it is not a readable JPEG.
 * Photos are drawn by the phone onto a canvas, so the pixels are already upright: the size
 * read here is the size the report shows.
 */
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      return width && height ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

/* ------------------------------------------------------------------ storage */

/**
 * Photos and report files go to R2 when it is set up and to Postgres when it is not, like
 * payment attachments. `storage` on each row says where its bytes are.
 */
export async function putShotBytes(recceId: number, data: Buffer): Promise<{ storage: "db" | "r2"; key: string | null }> {
  if (!objectStore) return { storage: "db", key: null };
  const key = `recces/${recceId}/photos/${randomUUID()}.jpg`;
  await objectStore.put(key, data, "image/jpeg");
  return { storage: "r2", key };
}

export async function readShot(shot: { id: number; storage: string; storage_key: string | null }): Promise<Buffer | null> {
  if (shot.storage === "r2") return shot.storage_key && objectStore ? objectStore.get(shot.storage_key) : null;
  const blob = await prisma.recceShotBlob.findUnique({ where: { shot_id: shot.id } });
  return blob ? Buffer.from(blob.data) : null;
}

/** Removes photo rows and their bytes. Bytes in R2 go after the rows, best effort. */
export async function deleteShots(where: Prisma.RecceShotWhereInput): Promise<number> {
  const shots = await prisma.recceShot.findMany({ where, select: { id: true, storage: true, storage_key: true } });
  if (!shots.length) return 0;
  await prisma.recceShot.deleteMany({ where: { id: { in: shots.map((s) => s.id) } } });
  for (const s of shots) {
    if (s.storage === "r2" && s.storage_key && objectStore) {
      await objectStore.remove(s.storage_key).catch((err) => console.error(`[recce] could not delete ${s.storage_key}:`, err));
    }
  }
  return shots.length;
}

export const FILE_MIME: Record<string, string> = {
  PDF: "application/pdf",
  PPTX: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Saves (or replaces) a recce's PDF or PPT. */
export async function saveReportFile(recceId: number, kind: "PDF" | "PPTX", data: Buffer): Promise<void> {
  const old = await prisma.recceFile.findUnique({ where: { recce_id_kind: { recce_id: recceId, kind } } });
  let storage: "db" | "r2" = "db";
  let key: string | null = null;
  if (objectStore) {
    storage = "r2";
    key = `recces/${recceId}/${kind.toLowerCase()}-${randomUUID()}`;
    await objectStore.put(key, data, FILE_MIME[kind]);
  }
  await prisma.$transaction(async (tx) => {
    if (old) await tx.recceFile.delete({ where: { id: old.id } });
    const file = await tx.recceFile.create({ data: { recce_id: recceId, kind, size_bytes: data.length, storage, storage_key: key } });
    if (storage === "db") await tx.recceFileBlob.create({ data: { file_id: file.id, data } });
  });
  if (old?.storage === "r2" && old.storage_key && objectStore) await objectStore.remove(old.storage_key).catch(() => {});
}

export async function readReportFile(file: { id: number; storage: string; storage_key: string | null }): Promise<Buffer | null> {
  if (file.storage === "r2") return file.storage_key && objectStore ? objectStore.get(file.storage_key) : null;
  const blob = await prisma.recceFileBlob.findUnique({ where: { file_id: file.id } });
  return blob ? Buffer.from(blob.data) : null;
}

/** Deletes a recce with its photos and files (bytes in R2 included). */
export async function deleteRecce(id: number): Promise<void> {
  await deleteShots({ recce_id: id });
  const files = await prisma.recceFile.findMany({ where: { recce_id: id }, select: { storage: true, storage_key: true } });
  await prisma.recce.delete({ where: { id } });
  for (const f of files) {
    if (f.storage === "r2" && f.storage_key && objectStore) await objectStore.remove(f.storage_key).catch(() => {});
  }
}

/* ------------------------------------------------------------------ submit check */

export interface RecceForCheck {
  client_id: number | null;
  lead_id: number | null;
  store_name: string;
  area_name: string;
  lat: number | null;
  shots: { kind: string; work_id: number | null }[];
  works: { id: number }[];
}

/** What is still missing before a recce may be submitted, in plain words. Empty when ready. */
export function missingForSubmit(r: RecceForCheck): string[] {
  const out: string[] = [];
  if (!r.client_id && !r.lead_id) out.push("Pick the client.");
  if (!r.store_name.trim()) out.push("Enter the store name.");
  if (!r.area_name.trim()) out.push("Enter the area.");
  if (r.lat == null) out.push("Take the store location.");
  const has = (kind: string) => r.shots.some((s) => s.kind === kind);
  if (!has("OUTSIDE")) out.push("Add the outside photo.");
  if (!has("INSIDE1")) out.push("Add the Inside 1 photo.");
  if (!has("INSIDE2")) out.push("Add the Inside 2 photo.");
  if (!r.works.length) out.push("Add at least one work.");
  const withPhoto = new Set(r.shots.filter((s) => s.kind === "WORK").map((s) => s.work_id));
  r.works.forEach((w, i) => {
    if (!withPhoto.has(w.id)) out.push(`Add the photo for work ${i + 1}.`);
  });
  return out;
}
