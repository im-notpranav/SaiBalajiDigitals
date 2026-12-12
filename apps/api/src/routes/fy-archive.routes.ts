import { Router } from "express";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";
import { archiveOverview, archivedYears, downloadArchive, mailArchive, removeArchivedYear } from "../controllers/fy-archive.controller";

const router = Router();

router.use(authenticate);
// Anyone signed in: the FY picker hides years already removed.
router.get("/years", archivedYears);
// The archive itself is the super admin's alone (owner, 2026-12-12).
router.get("/", authorize("ADMIN"), requireSuperAdmin, archiveOverview);
router.get("/:year/download", authorize("ADMIN"), requireSuperAdmin, downloadArchive);
router.post("/:year/mail", authorize("ADMIN"), requireSuperAdmin, mailArchive);
router.post("/:year/remove", authorize("ADMIN"), requireSuperAdmin, removeArchivedYear);

export default router;
