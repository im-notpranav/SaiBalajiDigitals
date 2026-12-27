import { Request, Response } from "express";
import { ADMIN_EMAIL, EMAIL_READY } from "../utils/config";
import { currentFyStartYear, fyOf } from "../utils/fy";
import {
  ArchiveError,
  archivableFy,
  archivableYears,
  mailFyArchive,
  previewRemoval,
  purgeFy,
  purgedYearList,
  readArchiveState,
} from "../services/fy-archive";
import { addPiece, currentJob, openUpload, readyBackup, startBackup, startRestore } from "../services/fy-backup";

/**
 * /api/fy-archive — the financial-year archive (owner, 2026-12-12). The software keeps the
 * current FY and the previous one; older years are mailed to the admin as Excel each April. The
 * super admin removes a year from Settings once its full backup is saved, and can put it back from
 * that file (owner, 2026-12-27). See services/fy-archive.ts and services/fy-backup.ts.
 */

function fail(res: Response, err: unknown) {
  if (err instanceof ArchiveError) return res.status(err.status).json({ message: err.message });
  console.error("fy-archive", err);
  return res.status(500).json({ message: "Internal server error" });
}

const yearOf = (req: Request) => {
  const y = Number(req.params.year);
  if (!Number.isInteger(y)) throw new ArchiveError(400, "Invalid year");
  return y;
};

const who = (req: Request) => ({ id: req.user!.id, name: req.user!.name });

/** GET /api/fy-archive/years — years already removed, so the FY picker leaves them out. */
export const archivedYears = (_req: Request, res: Response) => res.json({ purged: purgedYearList() });

/** GET /api/fy-archive — the years kept, and each older year with its mail and removal state. */
export const archiveOverview = async (_req: Request, res: Response) => {
  try {
    const current = currentFyStartYear();
    const state = await readArchiveState();
    const years = await Promise.all(
      archivableYears().map(async (year) => {
        const fy = fyOf(year);
        const { purged_fingerprint, ...record } = state[year] ?? {};
        const file = readyBackup(year);
        return {
          year,
          label: fy.label,
          record,
          /** The ZIP waiting on the server, to download again. */
          backup_file: file ? { size: file.size, digest: file.digest } : null,
          /** Whether a removed year can be put back from its file. */
          restorable: !!record.purged_at && (record.backups ?? []).some((b) => b.fingerprint === purged_fingerprint),
          preview: record.purged_at ? null : await previewRemoval(fy),
        };
      }),
    );
    return res.json({
      kept: [fyOf(current).label, fyOf(current - 1).label],
      /** The year that leaves next, and the day its mail goes. */
      next: { label: fyOf(current - 1).label, on: `${current + 1}-04-01` },
      admin_email: ADMIN_EMAIL || null,
      email_ready: EMAIL_READY && !!ADMIN_EMAIL,
      years,
      job: currentJob(),
    });
  } catch (err) {
    return fail(res, err);
  }
};

/** GET /api/fy-archive/job — how far the running backup or restore is. */
export const archiveJob = (_req: Request, res: Response) => res.json({ job: currentJob() });

/** POST /api/fy-archive/:year/backup — start making the year's full backup. */
export const makeBackup = async (req: Request, res: Response) => {
  try {
    return res.status(202).json({ job: await startBackup(yearOf(req), who(req)) });
  } catch (err) {
    return fail(res, err);
  }
};

/** GET /api/fy-archive/:year/backup/file — the full backup, once made. */
export const downloadBackup = (req: Request, res: Response) => {
  try {
    const file = readyBackup(yearOf(req));
    if (!file) throw new ArchiveError(404, "The backup file is no longer on the server. Make it again.");
    res.setHeader("Cache-Control", "no-store");
    return res.download(file.file, file.filename, (err) => {
      if (err && !res.headersSent) fail(res, err);
    });
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /api/fy-archive/:year/restore { digest, size } — open an upload of the year's backup. */
export const openRestoreUpload = async (req: Request, res: Response) => {
  try {
    return res.json(await openUpload(yearOf(req), String(req.body?.digest ?? ""), Number(req.body?.size)));
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /api/fy-archive/:year/restore/:upload/piece?at=0 — one piece of the file, as raw bytes. */
export const restorePiece = async (req: Request, res: Response) => {
  try {
    const at = Number(req.query.at);
    if (!Number.isSafeInteger(at) || at < 0 || !Buffer.isBuffer(req.body)) throw new ArchiveError(400, "Could not read this piece of the file.");
    return res.json(await addPiece(yearOf(req), String(req.params.upload), at, req.body));
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /api/fy-archive/:year/restore/:upload/start — check the file and put the year back. */
export const beginRestore = async (req: Request, res: Response) => {
  try {
    return res.status(202).json({ job: await startRestore(yearOf(req), String(req.params.upload), who(req)) });
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /api/fy-archive/:year/mail — mail the year's Excel file to the admin address now. */
export const mailArchive = async (req: Request, res: Response) => {
  try {
    return res.json(await mailFyArchive(yearOf(req), who(req)));
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /api/fy-archive/:year/remove { confirm: "FY 2025-26", digest } — remove the year from the software. */
export const removeArchivedYear = async (req: Request, res: Response) => {
  try {
    const year = yearOf(req);
    archivableFy(year);
    const confirm = typeof req.body?.confirm === "string" ? req.body.confirm : "";
    const digest = typeof req.body?.digest === "string" ? req.body.digest : "";
    return res.json({ removed: await purgeFy(year, who(req), confirm, digest) });
  } catch (err) {
    return fail(res, err);
  }
};
