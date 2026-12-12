/**
 * Recce reports and the nightly clean-up (owner, 2026-12-12, round 2).
 *
 * - Nothing is made at submit except, when the hidden copy address is set, the PDF for that email.
 * - The PDF or PPT is made when someone taps for it (the paster, the Admin or the client's CSM),
 *   then kept until midnight so the next tap gets it at once.
 * - At midnight India time every photo and every file of that day goes (storage). The recce's
 *   details stay, so older recces are details and Excel only.
 */
import { prisma } from "../../utils/prisma";
import { getSetting } from "../../utils/app-settings";
import { deleteShots, readReportFile, reportBaseName, saveReportFile } from "../../utils/recce";
import { objectStore } from "../../utils/object-store";
import { sendRecceCopyEmail } from "../email.service";
import { notifyUser } from "../notifications.service";
import { makePdf } from "./pdf";
import { makePptx } from "./pptx";
import { loadReportData } from "./report-data";

export type ReportKind = "PDF" | "PPTX";

/** Brevo takes up to about 10 MB per email once base64 is counted; stay well under. */
const MAX_ATTACH_BYTES = 6 * 1024 * 1024;
const IST_MS = 330 * 60_000;

/** Why a report cannot be made, in words for the person who tapped. */
export class ReportUnavailable extends Error {}

/** Two taps on the same file wait for one making, not two. */
const making = new Map<string, Promise<{ name: string; data: Buffer }>>();

/**
 * The recce's PDF or PPT: the one made earlier today, or a new one made from the photos now.
 * Throws ReportUnavailable once the photos are gone (after midnight) or before submit.
 */
export function reportFile(id: number, kind: ReportKind): Promise<{ name: string; data: Buffer }> {
  const key = `${id}:${kind}`;
  let p = making.get(key);
  if (!p) {
    p = makeOrReuse(id, kind).finally(() => making.delete(key));
    making.set(key, p);
  }
  return p;
}

async function makeOrReuse(id: number, kind: ReportKind) {
  const r = await prisma.recce.findUnique({
    where: { id },
    include: { client: { select: { short_name: true } }, files: { where: { kind } } },
  });
  if (!r || r.status !== "SUBMITTED") throw new ReportUnavailable("This recce is not submitted yet.");
  const name = `${reportBaseName(r, r.client?.short_name)}.${kind.toLowerCase()}`;
  const old = r.files[0] ? await readReportFile(r.files[0]) : null;
  if (old) return { name, data: old };
  if (r.purged_at) {
    throw new ReportUnavailable(
      "The photos of this recce were cleared at midnight, so its PDF and PPT can no longer be made. Excel still has its details.",
    );
  }
  let data: Buffer;
  try {
    const d = await loadReportData(id);
    data = kind === "PDF" ? await makePdf(d) : await makePptx(d);
  } catch (err: any) {
    if (/photo/i.test(String(err?.message))) throw new ReportUnavailable("Some photos of this recce are missing, so the report cannot be made.");
    throw err;
  }
  await saveReportFile(id, kind, data);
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
    include: { creator: { select: { name: true } }, works: true, client: { select: { csm_user_id: true } } },
  });
  if (!r) return;
  const what = `${r.recce_no} · ${r.store_name}, ${r.area_name}`;
  if (r.client?.csm_user_id && r.client.csm_user_id !== r.created_by) {
    await notifyUser(r.client.csm_user_id, "New recce", `${what}: the PDF and PPT can be downloaded until midnight.`, "info", null, "recces").catch(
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

/**
 * Deletes every recce photo and file made before `before` (default: the last midnight in India),
 * drafts' photos included, and marks the submitted recces as cleared.
 */
export async function purgeRecceMedia(before = lastIstMidnight()): Promise<{ photos: number; files: number }> {
  const photos = await deleteShots({ uploaded_at: { lt: before } });
  const files = await prisma.recceFile.findMany({ where: { created_at: { lt: before } }, select: { id: true, storage: true, storage_key: true } });
  if (files.length) await prisma.recceFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
  for (const f of files) {
    if (f.storage === "r2" && f.storage_key && objectStore) await objectStore.remove(f.storage_key).catch(() => {});
  }
  await prisma.recce.updateMany({ where: { status: "SUBMITTED", purged_at: null, submitted_at: { lt: before } }, data: { purged_at: new Date() } });
  return { photos, files: files.length };
}

let timer: NodeJS.Timeout | null = null;

async function runPurge() {
  try {
    const out = await purgeRecceMedia();
    if (out.photos || out.files) console.log(`[recce] midnight clean-up: ${out.photos} photo(s), ${out.files} file(s) deleted`);
  } catch (err) {
    console.error("[recce] midnight clean-up failed:", err);
  }
}

/** On start-up: clears anything left from before today, then again at every midnight in India. */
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
