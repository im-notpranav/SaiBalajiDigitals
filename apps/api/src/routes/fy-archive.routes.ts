import { Router } from "express";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import {
  archiveJob,
  archiveOverview,
  archivedYears,
  beginRestore,
  downloadBackup,
  mailArchive,
  makeBackup,
  openRestoreUpload,
  removeArchivedYear,
  restorePiece,
} from "../controllers/fy-archive.controller";
import { PIECE } from "../services/fy-backup";

const router = Router();

router.use(authenticate);
// Anyone signed in: the FY picker hides years already removed.
router.get("/years", archivedYears);
// The archive itself is the super admin's alone (owner, 2026-12-12).
router.get("/", authorize("ADMIN"), requireSuperAdmin, archiveOverview);
router.get("/job", authorize("ADMIN"), requireSuperAdmin, archiveJob);
router.post("/:year/backup", authorize("ADMIN"), requireSuperAdmin, makeBackup);
router.get("/:year/backup/file", authorize("ADMIN"), requireSuperAdmin, downloadBackup);
router.post("/:year/restore", authorize("ADMIN"), requireSuperAdmin, openRestoreUpload);
router.post("/:year/restore/:upload/piece", authorize("ADMIN"), requireSuperAdmin, rawUpload(PIECE, "16 MB a piece"), restorePiece);
router.post("/:year/restore/:upload/start", authorize("ADMIN"), requireSuperAdmin, beginRestore);
router.post("/:year/mail", authorize("ADMIN"), requireSuperAdmin, mailArchive);
router.post("/:year/remove", authorize("ADMIN"), requireSuperAdmin, removeArchivedYear);

export default router;
