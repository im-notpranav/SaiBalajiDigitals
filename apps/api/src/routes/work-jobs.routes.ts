import { Router } from "express";
import {
  listJobs,
  getJob,
  createJob,
  updateJob,
  setJobStatus,
  sendBackJob,
  orderOptions,
  dailyBoard,
  weeklyGrid,
  csmOptions,
  overview,
  jobDetails,
  createRoutePlan,
  routeSuggestions,
} from "../controllers/work-jobs.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { ALLOCATION_MANAGER_ROLES } from "../utils/roles";

const router = Router();

router.use(authenticate);
// Writable by the Operation Manager (see field-staff.routes.ts); no denyReadOnlyMutations.
router.use(authorize(...ALLOCATION_MANAGER_ROLES));

// Fixed paths first, so they are not taken for a job id.
router.get("/order-options", orderOptions);
// Route Plan (D19): several orders for one team on one day.
router.get("/route-suggestions", routeSuggestions);
router.post("/route-plan", createRoutePlan);
router.get("/board", dailyBoard);
router.get("/grid", weeklyGrid);
router.get("/csm-options", csmOptions);
router.get("/overview", overview);

router.get("/", listJobs);
router.post("/", createJob);
router.get("/:id", getJob);
router.get("/:id/details", jobDetails);
router.put("/:id", updateJob);
router.put("/:id/status", setJobStatus);
router.post("/:id/send-back", sendBackJob);

export default router;
