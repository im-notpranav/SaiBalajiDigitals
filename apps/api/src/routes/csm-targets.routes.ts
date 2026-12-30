import { Router } from "express";
import { decideIncentive, getSlabs, listTargets, listTopClients, payIncentive, previewPast, removeTarget, savePast, saveTarget, settlePast, targetSetup, updateSlabs, waiveRecovery } from "../controllers/csm-targets.controller";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

/** CSM targets and incentive (owner, 2026-12-30). The setup holds salaries: the Super Admin's alone. */
const router = Router();

router.use(authenticate);
router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

router.get("/", authorize("ADMIN", "CSM"), listTargets);
router.get("/top-clients", authorize("ADMIN", "ACCOUNTS", "CSM"), listTopClients);
router.get("/slabs", authorize("ADMIN"), getSlabs);
router.put("/slabs", authorize("ADMIN"), updateSlabs);
router.post("/incentives", authorize("ADMIN"), decideIncentive);
router.post("/incentives/:id/paid", authorize("ADMIN"), payIncentive);
router.post("/incentives/:id/waive", authorize("ADMIN"), waiveRecovery);

router.get("/setup", requireSuperAdmin, targetSetup);
router.put("/setup/:userId", requireSuperAdmin, saveTarget);
router.delete("/setup/entries/:id", requireSuperAdmin, removeTarget);
router.post("/past/preview", requireSuperAdmin, rawUpload(5 * 1024 * 1024, "5 MB"), previewPast);
router.post("/past", requireSuperAdmin, savePast);
router.patch("/past/:id", authorize("ADMIN"), settlePast);

export default router;
