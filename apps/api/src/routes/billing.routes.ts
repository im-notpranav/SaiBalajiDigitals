import { financeDecision } from "../controllers/finance-controls.controller";
import { Router } from "express";
import { approveCloseRequest, getBills, getOverdueBills, getToBill, listCloseRequests, rejectCloseRequest } from "../controllers/billing.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Accounts after the bills: overdue bills (D15) and close-short requests (D14). */
const router = Router();

router.use(authenticate);

router.get("/overdue", authorize("ACCOUNTS", "ADMIN"), getOverdueBills);
// The accountant's two lists (2026-12-20): work to bill, and the bills raised.
router.get("/to-bill", authorize("ACCOUNTS", "ADMIN"), getToBill);
router.get("/bills", authorize("ACCOUNTS", "ADMIN"), getBills);
router.get("/close-requests", authorize("ACCOUNTS", "ADMIN"), listCloseRequests);
router.post("/close-requests/:id/approve", authorize("ADMIN"), approveCloseRequest);
router.post("/close-requests/:id/reject", authorize("ADMIN"), rejectCloseRequest);

router.post("/:id/advance", authorize("ADMIN"), financeDecision("advance"));
router.post("/:id/cash-review", authorize("ACCOUNTS"), financeDecision("cash"));

export default router;
