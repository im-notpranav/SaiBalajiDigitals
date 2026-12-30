/**
 * Recce reports and the nightly clean-up (owner, 2026-12-12, rounds 2 and 3).
 *
 * - Nothing is made at submit except, when the hidden copy address is set, the PDF for that email.
 * - The PDF or PPT is made when someone taps for it (the paster, the Admin or the client's CSM),
 *   then kept until midnight so the next tap that day gets it at once.
 * - Photos are kept for 60 days after the recce is submitted (owner, round 3: "after every
 *   2 months, the recce should be deleted, but the Excel data must be there"), so the PDF and
 *   PPT can be made again until then. Every midnight India time the clean-up deletes the files
 *   made before that midnight and the photos of recces past their 60 days. The recce's details
 *   stay, so older recces are details and Excel only.
 */
import { clientCsms, csmIn } from "../../utils/client-owner";
import { prisma } from "../../utils/prisma";
import { getSetting } from "../../utils/app-settings";
import { deleteShots, readReportFile, reportBaseName, saveReportFile } from "../../utils/recce";
import { objectStore } from "../../utils/object-store";
import { sendRecceCopyEmail } from "../email.service";
import { notifyUser } from "../notifications.service";
import { buildDeck } from "./deck";
import { makePdf } from "./pdf";
import { makePptx } from "./pptx";
import { sendMonthlyRecces } from "./monthly";
import { houseAdmin, loadReportData } from "./report-data";

export type ReportKind = "PDF" | "PPTX";

/** Days a submitted recce keeps its photos. Drafts lose photos this long after taking them. */
export const KEEP_DAYS = 60;
const DAY_MS = 86_400_000;

/** Brevo takes up to about 10 MB per email once base64 is counted; stay well under. */
const MAX_ATTACH_BYTES = 6 * 1024 * 1024;
const IST_MS = 330 * 60_000;

/** Why a report cannot be made, in words for the person who tapped. */
export class ReportUnavailable extends Error {}

/** Two taps on the same file wait for one making, not two. */
const making = new Map<string, Promise<{ name: string; data: Buffer }>>();

/**
 * The recce's PDF or PPT: the one made earlier today, or a new one made from the photos now.
 * Throws ReportUnavailable once the photos are gone (after 60 days) or before submit.
 */
export function reportFile(id: number, kind: ReportKind): Promise<{ name: string; data: Buffer }> {
  const key = `${id}:${kind}`;
  let p = making.get(key);
  if (!p) {
    const made: Promise<{ name: string; data: Buffer }> = makeOrReuse(id, kind).finally(() => {
      if (making.get(key) === made) making.delete(key);
    });
    p = made;
    making.set(key, made);
  }
  return p;
}

/**
 * Forgets the recce's made PDF and PPT, so the next tap makes them again with its newest photos
 * (an after photo came in or was sent back). One being made right now is not kept either: see
 * the updated_at check in makeOrReuse.
 */
export async function dropReportFiles(id: number): Promise<void> {
  making.delete(`${id}:PDF`);
  making.delete(`${id}:PPTX`);
  const files = await prisma.recceFile.findMany({ where: { recce_id: id }, select: { id: true, storage: true, storage_key: true } });
  if (!files.length) return;
  await prisma.recceFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
  for (const f of files) {
    if (f.storage === "r2" && f.storage_key && objectStore) await objectStore.remove(f.storage_key).catch(() => {});
  }
}

async function makeOrReuse(id: number, kind: ReportKind) {
  const r = await prisma.recce.findUnique({
    where: { id },
    include: { client: { select: { short_name: true } }, files: { where: { kind } } },
  });
  if (!r || r.status !== "SUBMITTED") throw new ReportUnavailable("This Recce is not submitted yet.");
  const name = `${reportBaseName(r, r.client?.short_name)}.${kind.toLowerCase()}`;
  const old = r.files[0] ? await readReportFile(r.files[0]) : null;
  if (old) return { name, data: old };
  if (r.purged_at) {
    throw new ReportUnavailable(
      `The photos of this Recce were cleared ${KEEP_DAYS} days after it was submitted, so its PDF and PPT can no longer be made. Excel still has its details.`,
    );
  }
  let data: Buffer;
  try {
    const d = await loadReportData(id);
    const deck = buildDeck(d, await getSetting("recce_contacts"), await getSetting("recce_social"));
    const title = `Recce ${d.recce_no} ${d.store}`;
    data = kind === "PDF" ? await makePdf(deck, title) : await makePptx(deck, title);
  } catch (err: any) {
    if (/photo/i.test(String(err?.message))) throw new ReportUnavailable("Some photos of this Recce are missing, so the report cannot be made.");
    throw err;
  }
  // A photo that came in while this was being made would be missing from the kept file.
  const now = await prisma.recce.findUnique({ where: { id }, select: { updated_at: true } });
  if (now?.updated_at.getTime() === r.updated_at.getTime()) await saveReportFile(id, kind, data);
  return { name, data };
}

/* ------------------------------------------------------------------ after submit */

const pending = new Set<Promise<unknown>>();

/** Resolves once the after-submit work (notice, hidden email) is done (for tests and shutdown). */
export async function recceQueueIdle(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

/** Tells the client's CSM, and sends the hidden copy. Runs after submit has answered. */
export function afterSubmit(id: number): void {
  const p: Promise<unknown> = sendAfterSubmit(id)
    .catch((err) => console.error(`[recce] after-submit work for ${id} failed:`, err))
    .finally(() => pending.delete(p));
  pending.add(p);
}

async function sendAfterSubmit(id: number) {
  const r = await prisma.recce.findUnique({
    where: { id },
    include: { creator: { select: { name: true } }, works: true, client: { select: clientCsms }, lead: { select: { csm_user_id: true } } },
  });
  if (!r) return;
  const what = `${r.recce_no} · ${r.store_name}, ${r.area_name}`;
  // The client's CSM (a lead's, before it is a client), or for a client with none (CSM "Sai
  // Balaji Digitals") the Admin picked in Settings.
  const owner = csmIn(r.client, r.branch_id)?.csm_user_id ?? (r.client_id ? null : r.lead?.csm_user_id) ?? (await houseAdmin())?.id ?? null;
  if (owner && owner !== r.created_by) {
    await notifyUser(owner, "New Recce", `${what}: the PDF and PPT can be downloaded for ${KEEP_DAYS} days.`, "info", null, `recces/${id}`).catch(
      () => {},
    );
  }

  const to = await getSetting("recce_copy_email");
  if (!to) return;
  try {
    const pdf = await reportFile(id, "PDF");
    const sft = r.works.reduce((s, w) => s + (Number(w.width_in) * Number(w.height_in) * w.qty) / 144, 0);
    const when = new Date((r.submitted_at ?? new Date()).getTime() + IST_MS);
    await sendRecceCopyEmail(
      to,
      {
        recce_no: r.recce_no ?? "",
        client: r.client_name,
        store: r.store_name,
        area: r.area_name,
        date: `${String(when.getUTCDate()).padStart(2, "0")}-${String(when.getUTCMonth() + 1).padStart(2, "0")}-${when.getUTCFullYear()}`,
        recce_by: r.creator.name,
        works: r.works.length,
        total_sft: Math.round(sft * 100) / 100,
      },
      pdf.data.length <= MAX_ATTACH_BYTES ? pdf : null,
    );
    await prisma.recce.update({ where: { id }, data: { emailed_at: new Date() } });
  } catch (err) {
    console.error(`[recce] hidden copy of ${id} not sent:`, err);
  }
}

/* ------------------------------------------------------------------ midnight clean-up */

/** The last midnight in India before `now`, as a UTC instant. */
export function lastIstMidnight(now = new Date()): Date {
  const ist = new Date(now.getTime() + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS);
}

/** When a recce submitted at `at` loses its photos. */
export const clearsAt = (at: Date) => new Date(at.getTime() + KEEP_DAYS * DAY_MS);

/**
 * The nightly clean-up: deletes the PDFs and PPTs made before the last midnight in India, and
 * the photos of recces submitted more than 60 days ago (drafts: photos taken that long ago).
 * Those recces are marked as cleared.
 */
export async function purgeRecceMedia(now = new Date()): Promise<{ photos: number; files: number }> {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * DAY_MS);
  const photos = await deleteShots({
    OR: [{ recce: { status: "SUBMITTED", submitted_at: { lt: cutoff } } }, { recce: { status: "DRAFT" }, uploaded_at: { lt: cutoff } }],
  });
  const files = await prisma.recceFile.findMany({
    where: { created_at: { lt: lastIstMidnight(now) } },
    select: { id: true, storage: true, storage_key: true },
  });
  if (files.length) await prisma.recceFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
  for (const f of files) {
    if (f.storage === "r2" && f.storage_key && objectStore) await objectStore.remove(f.storage_key).catch(() => {});
  }
  await prisma.recce.updateMany({ where: { status: "SUBMITTED", purged_at: null, submitted_at: { lt: cutoff } }, data: { purged_at: now } });
  return { photos, files: files.length };
}

let timer: NodeJS.Timeout | null = null;

async function runPurge() {
  try {
    const out = await purgeRecceMedia();
    if (out.photos || out.files) console.log(`[recce] nightly clean-up: ${out.photos} photo(s), ${out.files} file(s) deleted`);
  } catch (err) {
    console.error("[recce] nightly clean-up failed:", err);
  }
  try {
    if ((await sendMonthlyRecces()) === "sent") console.log("[recce] last month's recces emailed to the hidden copy address");
  } catch (err) {
    console.error("[recce] monthly email failed:", err);
  }
}

/** On start-up: runs the clean-up once, then again at every midnight in India. */
export async function startRecceWorker(): Promise<void> {
  await runPurge();
  const schedule = () => {
    const next = lastIstMidnight().getTime() + 86_400_000;
    timer = setTimeout(
      async () => {
        await runPurge();
        schedule();
      },
      Math.max(1000, next - Date.now() + 5000),
    );
    timer.unref?.();
  };
  schedule();
}
