import { Router } from "express";
import { listBranches, updateBranch } from "../controllers/branches.controller";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";

const router = Router();

router.use(authenticate);
router.get("/", authorize("ADMIN"), listBranches);
router.patch("/:id", authorize("ADMIN"), requireSuperAdmin, updateBranch);

export default router;
