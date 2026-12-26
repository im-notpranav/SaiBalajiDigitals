import { Router } from "express";
import { oversight } from "../controllers/oversight.controller";
import { getDashboard, getAdminDashboard, getAdminWaiting, getCsmDashboard, getProdManagerDashboard, getAccountantDashboard, getOpsHeadOverview } from "../controllers/dashboard.controller";
import { getDesignerDashboard } from "../controllers/design.controller";
import { getPendingByCsm } from "../controllers/day-sheets.controller";
import { csmOrders } from "../controllers/csm-orders.controller";
import { authenticate, authorize , denyReadOnlyMutations } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";

const router = Router();

router.use(authenticate);
router.use(denyReadOnlyMutations);
router.get("/oversight",authorize("ADMIN"),oversight);
const dashboardCache = cacheResponse(30_000, "user"); // cleared by any change; see response-cache.ts

// The Production Manager has the Production Tracker instead, with no money (D2).
router.get("/admin", authorize("ADMIN"), dashboardCache, getAdminDashboard);
// What waits on the Admin, then the money (D4). Not cached.
router.get("/admin-waiting", authorize("ADMIN"), getAdminWaiting);
// The Operations Head's overview. Their reads act as the Admin's (auth.middleware.ts).
router.get("/ops-head", authorize("ADMIN"), getOpsHeadOverview);
router.get("/pending-by-csm", authorize("ADMIN", "OPERATION_MANAGER"), dashboardCache, getPendingByCsm);
// Every CSM's orders with their amounts, for the Operations Head (2026-12-26).
router.get("/csm-orders", authorize("ADMIN"), dashboardCache, csmOrders);
// Order values: not for the Production Manager (D2).
router.get("/csm", authorize("CSM", "ADMIN"), dashboardCache, getCsmDashboard);
router.get("/prod-manager", authorize("PRODUCTION_MANAGER", "ADMIN"), dashboardCache, getProdManagerDashboard);
router.get("/designer", authorize("DESIGNER", "ADMIN"), getDesignerDashboard);
router.get("/accountant", authorize("ACCOUNTS", "ADMIN"), dashboardCache, getAccountantDashboard);
router.get("/", authorize("ADMIN", "OPERATION_MANAGER", "CSM", "ACCOUNTS", "PRODUCTION", "PRODUCTION_MANAGER"), dashboardCache, getDashboard);

export default router;
