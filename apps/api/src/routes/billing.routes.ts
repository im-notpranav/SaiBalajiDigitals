import { financeDecision } from "../controllers/finance-controls.controller";
import { Router } from "express";
import { approveCloseRequest, getBills, getOverdueBills, getToBill, listCloseRequests, rejectCloseRequest } from "../controllers/billing.controller";
import { askForBills, BILL_FILE_MAX, confirmBill, getBillFile, listBillRequests, listPaymentOrders, promiseBill, remindCsms, settleBillRequest, submitBill, uploadBillFile } from "../controllers/accounts.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

/** Accounts after the bills: overdue bills (D15) and close-short requests (D14). */
const router = Router();

router.use(authenticate);

router.get("/overdue", authorize("ACCOUNTS", "ADMIN"), getOverdueBills);
// The accountant's two lists (2026-12-20): work to bill, and the bills raised.
router.get("/to-bill", authorize("ACCOUNTS", "ADMIN"), getToBill);
router.get("/bills", authorize("ACCOUNTS", "ADMIN"), getBills);
// Payment Update finds any order (2026-12-22).
router.get("/payment-orders", authorize("ACCOUNTS", "ADMIN"), listPaymentOrders);
// Bills asked of the CSM, sent by them and confirmed by Accounts (2026-12-22).
router.get("/requests", authorize("ACCOUNTS", "ADMIN", "CSM"), listBillRequests);
router.post("/requests", authorize("ACCOUNTS", "ADMIN"), askForBills);
// Chasing them: one reminder per CSM, and the CSM's date and reason (2026-12-23).
router.post("/requests/remind", authorize("ACCOUNTS", "ADMIN"), remindCsms);
router.post("/requests/:id/promise", authorize("CSM"), promiseBill);
router.get("/requests/:id/file", authorize("ACCOUNTS", "ADMIN", "CSM"), getBillFile);
router.post("/requests/:id/file", authorize("CSM"), rawUpload(BILL_FILE_MAX, "5 MB"), uploadBillFile);
router.post("/requests/:id/submit", authorize("CSM"), submitBill);
router.post("/requests/:id/confirm", authorize("ACCOUNTS", "ADMIN"), confirmBill);
router.post("/requests/:id/return", authorize("ACCOUNTS", "ADMIN"), settleBillRequest("RETURNED"));
router.post("/requests/:id/cancel", authorize("ACCOUNTS", "ADMIN"), settleBillRequest("CANCELLED"));
router.get("/close-requests", authorize("ACCOUNTS", "ADMIN"), listCloseRequests);
router.post("/close-requests/:id/approve", authorize("ADMIN"), approveCloseRequest);
router.post("/close-requests/:id/reject", authorize("ADMIN"), rejectCloseRequest);

router.post("/:id/advance", authorize("ADMIN"), financeDecision("advance"));
router.post("/:id/cash-review", authorize("ACCOUNTS"), financeDecision("cash"));

export default router;
