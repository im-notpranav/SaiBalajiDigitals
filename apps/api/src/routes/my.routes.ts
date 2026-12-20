import { Router } from "express";
import { myJobs, myJobStatus, myWeeklyGrid } from "../controllers/work-jobs.controller";
import { myLeave, requestMyLeave, withdrawMyLeave } from "../controllers/leave.controller";
import { myOvertime } from "../controllers/overtime.controller";
import { myMonthExport } from "../controllers/my-export.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { FIELD_ROLES } from "../utils/roles";

/** Self-service for field staff: only ever their own records. */
const router = Router();

router.use(authenticate);
router.use(authorize(...FIELD_ROLES));

router.get("/work-jobs", myJobs);
router.get("/work-jobs/grid", myWeeklyGrid);
router.put("/work-jobs/:id/status", myJobStatus);
router.get("/leave", myLeave);
router.post("/leave", requestMyLeave);
router.put("/leave/:id/withdraw", withdrawMyLeave);
router.get("/overtime", myOvertime);
// One Excel of the month, the same for Paster, Helper and Driver (2026-12-20).
router.get("/export", myMonthExport);

export default router;
