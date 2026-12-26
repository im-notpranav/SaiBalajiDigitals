import { Router } from "express";
import { countOverdueTasks, listOverdueTasks, remindOverdueTask } from "../controllers/overdue-tasks.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The Production Manager's overdue tasks (owner, 2026-12-26); the admin may read them too. */
const router = Router();
router.use(authenticate);
router.use(authorize("ADMIN", "OPERATION_MANAGER"));
router.get("/", listOverdueTasks);
router.get("/count", countOverdueTasks);
router.post("/:id/remind", remindOverdueTask);
export default router;
