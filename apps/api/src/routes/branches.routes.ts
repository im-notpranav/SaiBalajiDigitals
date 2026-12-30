import { Router } from "express";
import { listBranches, setBranchOpen, updateBranch } from "../controllers/branches.controller";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";

const router = Router();

router.use(authenticate);
router.get("/", authorize("ADMIN"), listBranches);
router.patch("/:id", authorize("ADMIN"), requireSuperAdmin, updateBranch);
router.post("/:id/open", authorize("ADMIN"), requireSuperAdmin, setBranchOpen(true));
router.post("/:id/close", authorize("ADMIN"), requireSuperAdmin, setBranchOpen(false));

export default router;
