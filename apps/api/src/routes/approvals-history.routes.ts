import { Router } from "express";
import { approvalsHistory, historyFilters } from "../controllers/approvals-history.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Who approved what: the Admin, and the Operations Head who reads as one. */
const router = Router();
router.use(authenticate, authorize("ADMIN"));

router.get("/", approvalsHistory);
router.get("/filters", historyFilters);

export default router;
