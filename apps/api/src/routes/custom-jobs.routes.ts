import { Router } from "express";
import { approveCustomJob, listCustomJobs, rejectCustomJob } from "../controllers/custom-jobs.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { ALLOCATION_MANAGER_ROLES } from "../utils/roles";

/** Custom job requests from field staff, decided by the Production Manager or the Admin. */
const router = Router();
router.use(authenticate, authorize(...ALLOCATION_MANAGER_ROLES));
router.get("/", listCustomJobs);
router.post("/:id/approve", approveCustomJob);
router.post("/:id/reject", rejectCustomJob);

export default router;
