import { Router } from "express";
import { decideOvertime, editOvertime, listOvertime } from "../controllers/overtime.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { ALLOCATION_MANAGER_ROLES } from "../utils/roles";

const router = Router();

router.use(authenticate);

// Cost Control reads approved overtime only; the controller sees to that.
router.get("/", authorize(...ALLOCATION_MANAGER_ROLES, "COST_CONTROL_MANAGER"), listOvertime);

// The Production Manager decides, with the Admin as backup (owner, 2026-12-27).
router.use(authorize(...ALLOCATION_MANAGER_ROLES));
router.put("/decision", decideOvertime); // Fixed path before /:id.
router.put("/:id", editOvertime);

export default router;
