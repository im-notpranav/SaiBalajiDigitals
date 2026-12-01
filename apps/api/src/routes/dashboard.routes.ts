import { Router } from "express";
import { getDashboard, getAdminDashboard, getCsmDashboard, getProdManagerDashboard, getAccountantDashboard } from "../controllers/dashboard.controller";
import { getPendingByCsm } from "../controllers/day-sheets.controller";
import { authenticate, authorize , denyReadOnlyMutations } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";

const router = Router();

router.use(authenticate);
router.use(denyReadOnlyMutations);
const dashboardCache = cacheResponse(30_000, "user"); // cleared by any change; see response-cache.ts

router.get("/admin", authorize("ADMIN", "OPERATION_MANAGER"), dashboardCache, getAdminDashboard);
router.get("/pending-by-csm", authorize("ADMIN", "OPERATION_MANAGER"), dashboardCache, getPendingByCsm);
router.get("/csm", authorize("CSM", "ADMIN", "OPERATION_MANAGER"), dashboardCache, getCsmDashboard);
router.get("/prod-manager", authorize("PRODUCTION_MANAGER", "ADMIN"), dashboardCache, getProdManagerDashboard);
router.get("/accountant", authorize("ACCOUNTS", "ADMIN"), dashboardCache, getAccountantDashboard);
router.get("/", authorize("ADMIN", "OPERATION_MANAGER", "CSM", "ACCOUNTS", "PRODUCTION", "PRODUCTION_MANAGER"), dashboardCache, getDashboard);

export default router;
