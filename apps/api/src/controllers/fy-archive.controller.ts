import { Request, Response } from "express";
import { ADMIN_EMAIL, BREVO_API_KEY } from "../utils/config";
import { currentFyStartYear, fyOf } from "../utils/fy";
import {
  ArchiveError,
  archivableFy,
  archivableYears,
  downloadFyArchive,
  mailFyArchive,
  previewRemoval,
  purgeFy,
  purgedYearList,
  readArchiveState,
} from "../services/fy-archive";

/**
 * /api/fy-archive — the financial-year archive (owner, 2026-12-12). The software keeps the
 * current FY and the previous one; older years are mailed to the admin as Excel each April and
 * removed by the super admin from Settings. See services/fy-archive.ts.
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
        const record = state[year] ?? {};
        return { year, label: fy.label, record, preview: record.purged_at ? null : await previewRemoval(fy) };
      }),
    );
    return res.json({
      kept: [fyOf(current).label, fyOf(current - 1).label],
      /** The year that leaves next, and the day its mail goes. */
      next: { label: fyOf(current - 1).label, on: `${current + 1}-04-01` },
      admin_email: ADMIN_EMAIL || null,
      email_ready: !!BREVO_API_KEY && !!ADMIN_EMAIL,
      years,
    });
  } catch (err) {
    return fail(res, err);
  }
};

/** GET /api/fy-archive/:year/download — the year's Excel file. */
export const downloadArchive = async (req: Request, res: Response) => {
  try {
    const { buffer, filename } = await downloadFyArchive(yearOf(req), who(req));
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.send(buffer);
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

/** POST /api/fy-archive/:year/remove { confirm: "FY 2025-26" } — remove the year from the software. */
export const removeArchivedYear = async (req: Request, res: Response) => {
  try {
    const year = yearOf(req);
    archivableFy(year);
    const confirm = typeof req.body?.confirm === "string" ? req.body.confirm : "";
    return res.json({ removed: await purgeFy(year, who(req), confirm) });
  } catch (err) {
    return fail(res, err);
  }
};
