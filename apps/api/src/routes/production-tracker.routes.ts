import { Router } from "express";
import { productionTracker } from "../controllers/production-tracker.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The Production Manager's tracker (D2); the admin sees it too. */
const router = Router();
router.use(authenticate);
router.get("/", authorize("ADMIN", "OPERATION_MANAGER"), productionTracker);
export default router;
