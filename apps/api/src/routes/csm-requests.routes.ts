import { Router } from "express";
import { answerCover, approveDay, approveLeave, askDay, askLeave, cancelDay, cancelLeave, covering, csmAttendance, listCovers, listDays, listLeaves, pickCover, rejectDay, rejectLeave } from "../controllers/csm-requests.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** CSM visits, no-uniform days and leave with cover (owner, 2026-12-30). */
const router = Router();
router.use(authenticate);

router.get("/covering", covering);
router.get("/attendance", authorize("ADMIN", "COST_CONTROL_MANAGER"), csmAttendance);

router.get("/days", authorize("CSM", "ADMIN"), listDays);
router.post("/days", authorize("CSM"), askDay);
router.post("/days/:id/approve", authorize("ADMIN"), approveDay);
router.post("/days/:id/reject", authorize("ADMIN"), rejectDay);
router.post("/days/:id/cancel", authorize("CSM"), cancelDay);

router.get("/leaves", authorize("CSM", "ADMIN"), listLeaves);
router.get("/leaves/covers", authorize("CSM", "ADMIN"), listCovers);
router.post("/leaves", authorize("CSM"), askLeave);
router.post("/leaves/:id/accept", authorize("CSM"), answerCover(true));
router.post("/leaves/:id/refuse", authorize("CSM"), answerCover(false));
router.post("/leaves/:id/cover", authorize("CSM"), pickCover);
router.post("/leaves/:id/approve", authorize("ADMIN"), approveLeave);
router.post("/leaves/:id/reject", authorize("ADMIN"), rejectLeave);
router.post("/leaves/:id/cancel", authorize("CSM", "ADMIN"), cancelLeave);

export default router;
