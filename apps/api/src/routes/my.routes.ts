import { Router } from "express";
import { myJobs, myJobStatus, myWeeklyGrid } from "../controllers/work-jobs.controller";
import { myLeave, requestMyLeave, withdrawMyLeave } from "../controllers/leave.controller";
import { myOvertime } from "../controllers/overtime.controller";
import { areaNames, myCustomJobs, requestCustomJob } from "../controllers/custom-jobs.controller";
import { myMonthExport } from "../controllers/my-export.controller";
import { addMyJobPhoto, myJobPhoto, myJobPhotos, removeMyJobPhoto } from "../controllers/job-photos.controller";
import { rawUpload } from "../middlewares/raw-upload";
import { PHOTO_LIMIT } from "../services/client-order";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { FIELD_ROLES } from "../utils/roles";

/** Self-service for field staff: only ever their own records. */
const router = Router();

router.use(authenticate);
router.use(authorize(...FIELD_ROLES));

router.get("/work-jobs", myJobs);
router.get("/work-jobs/grid", myWeeklyGrid);
router.put("/work-jobs/:id/status", myJobStatus);
// Before and after photos of each store (owner, 2026-12-30).
router.get("/work-jobs/:id/photos", myJobPhotos);
router.post("/work-jobs/:id/photos", rawUpload(PHOTO_LIMIT, "5 MB"), addMyJobPhoto);
router.get("/work-jobs/:id/photos/:photoId", myJobPhoto);
router.delete("/work-jobs/:id/photos/:photoId", removeMyJobPhoto);
// Custom jobs they ask for (2026-12-27).
router.get("/areas", areaNames);
router.get("/custom-jobs", myCustomJobs);
router.post("/custom-jobs", requestCustomJob);
router.get("/leave", myLeave);
router.post("/leave", requestMyLeave);
router.put("/leave/:id/withdraw", withdrawMyLeave);
router.get("/overtime", myOvertime);
// One Excel of the month, the same for Paster, Helper and Driver (2026-12-20).
router.get("/export", myMonthExport);

export default router;
