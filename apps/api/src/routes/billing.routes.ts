import { Router } from "express";
import { approveCloseRequest, getOverdueBills, listCloseRequests, rejectCloseRequest } from "../controllers/billing.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Accounts after the bills: overdue bills (D15) and close-short requests (D14). */
const router = Router();

router.use(authenticate);

router.get("/overdue", authorize("ACCOUNTS", "ADMIN"), getOverdueBills);
router.get("/close-requests", authorize("ACCOUNTS", "ADMIN"), listCloseRequests);
router.post("/close-requests/:id/approve", authorize("ADMIN"), approveCloseRequest);
router.post("/close-requests/:id/reject", authorize("ADMIN"), rejectCloseRequest);

export default router;
