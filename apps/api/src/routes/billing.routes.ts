import { financeDecision } from "../controllers/finance-controls.controller";
import { Router } from "express";
import { approveCloseRequest, getBills, getOverdueBills, getToBill, listCloseRequests, rejectCloseRequest } from "../controllers/billing.controller";
import { BILL_FILE_MAX, cancelBillRequest, getBillFile, listBillRequests, listPaymentOrders, makeRequestedBill, remindCsms, requestBill, uploadBillFile } from "../controllers/accounts.controller";
import { addPaper, getPaper, listOrderPapers, removePaper } from "../controllers/bill-papers.controller";
import { approveClaim, cancelClaim, createClaim, editClaim, getClaimPhoto, listClaims, listOrderClaims, rejectClaim } from "../controllers/payment-claims.controller";
import { approveCreditNote, askCreditNote, cancelCreditNote, issueCreditNote, listCreditNotes, orderCreditNotes, rejectCreditNote, setBillPapers } from "../controllers/credit-notes.controller";
import { addNoteFile, getNoteFile, removeNoteFile } from "../controllers/credit-note-files.controller";
import { emailInvoice, emailReceipt, emailStatement, invoiceEmailDraft, listStatements, receiptEmailDraft, statementEmailDraft } from "../controllers/client-emails.controller";
import { emailLimiter } from "../utils/email-limit";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { PAPER_MAX, PAPER_MAX_LABEL } from "../utils/bill-files";

/** Accounts after the bills: overdue bills (D15) and close-short requests (D14). */
const router = Router();

router.use(authenticate);

router.get("/overdue", authorize("ACCOUNTS", "ADMIN"), getOverdueBills);
// The accountant's two lists (2026-12-20): work to bill, and the bills raised.
router.get("/to-bill", authorize("ACCOUNTS", "ADMIN", "CSM"), getToBill);
router.get("/bills", authorize("ACCOUNTS", "ADMIN"), getBills);
// Payment Update finds any order (2026-12-22).
router.get("/payment-orders", authorize("ACCOUNTS", "ADMIN"), listPaymentOrders);
// The CSM asks for a bill and Accounts makes it (2026-12-24).
router.get("/requests", authorize("ACCOUNTS", "ADMIN", "CSM"), listBillRequests);
router.post("/requests", authorize("CSM", "ADMIN"), requestBill);
// Installed work nobody asked a bill for: one reminder per CSM.
router.post("/remind", authorize("ACCOUNTS", "ADMIN"), remindCsms);
router.get("/requests/:id/file", authorize("ACCOUNTS", "ADMIN", "CSM"), getBillFile);
router.post("/requests/:id/file", authorize("ACCOUNTS", "ADMIN"), rawUpload(BILL_FILE_MAX, "5 MB"), uploadBillFile);
router.post("/requests/:id/bill", authorize("ACCOUNTS", "ADMIN"), makeRequestedBill);
router.post("/requests/:id/cancel", authorize("ACCOUNTS", "ADMIN", "CSM"), cancelBillRequest);
// A bill to the client by email, once Accounts has checked the address (2026-12-30).
router.get("/invoices/:id/email", authorize("ACCOUNTS", "ADMIN"), invoiceEmailDraft);
router.post("/invoices/:id/email", authorize("ACCOUNTS", "ADMIN"), emailLimiter, emailInvoice);
// The receipt of a payment, and a client's statement of unpaid invoices.
router.get("/payments/:id/email", authorize("ACCOUNTS", "ADMIN"), receiptEmailDraft);
router.post("/payments/:id/email", authorize("ACCOUNTS", "ADMIN"), emailLimiter, emailReceipt);
router.get("/statements", authorize("ACCOUNTS", "ADMIN"), listStatements);
router.get("/statements/:id/email", authorize("ACCOUNTS", "ADMIN"), statementEmailDraft);
router.post("/statements/:id/email", authorize("ACCOUNTS", "ADMIN"), emailLimiter, emailStatement);
// The papers a CSM sends with a request (2026-12-29); the controller checks the order is theirs.
router.get("/orders/:id/papers", authorize("ACCOUNTS", "ADMIN", "CSM"), listOrderPapers);
router.get("/requests/:id/papers/:paperId", authorize("ACCOUNTS", "ADMIN", "CSM"), getPaper);
router.post("/requests/:id/papers", authorize("CSM", "ADMIN"), rawUpload(PAPER_MAX, PAPER_MAX_LABEL), addPaper);
router.delete("/requests/:id/papers/:paperId", authorize("CSM", "ADMIN"), removePaper);
// Money a CSM says the client paid (2026-12-29); Accounts or an Admin decides.
router.get("/claims", authorize("ACCOUNTS", "ADMIN"), listClaims);
router.get("/orders/:id/claims", authorize("ACCOUNTS", "ADMIN", "CSM"), listOrderClaims);
router.get("/claims/:id/photo", authorize("ACCOUNTS", "ADMIN", "CSM"), getClaimPhoto);
router.post("/claims", authorize("CSM"), createClaim);
router.put("/claims/:id", authorize("CSM"), editClaim);
router.post("/claims/:id/cancel", authorize("CSM"), cancelClaim);
router.post("/claims/:id/approve", authorize("ACCOUNTS", "ADMIN"), approveClaim);
router.post("/claims/:id/reject", authorize("ACCOUNTS", "ADMIN"), rejectClaim);
// Credit notes, and the papers that come back on a bill (2026-12-30): the CSM or Accounts (2027-01-02) asks, the Admin approves, Accounts issues.
router.get("/credit-notes", authorize("ACCOUNTS", "ADMIN", "CSM"), listCreditNotes);
router.get("/orders/:id/credit-notes", authorize("ACCOUNTS", "ADMIN", "CSM"), orderCreditNotes);
router.post("/credit-notes", authorize("CSM", "ADMIN", "ACCOUNTS"), askCreditNote);
router.post("/credit-notes/:id/approve", authorize("ADMIN"), approveCreditNote);
router.post("/credit-notes/:id/reject", authorize("ADMIN", "ACCOUNTS"), rejectCreditNote);
router.post("/credit-notes/:id/issue", authorize("ACCOUNTS"), issueCreditNote);
router.post("/credit-notes/:id/cancel", authorize("CSM", "ADMIN", "ACCOUNTS"), cancelCreditNote);
router.post("/credit-notes/:id/files", authorize("CSM", "ADMIN", "ACCOUNTS"), rawUpload(PAPER_MAX, PAPER_MAX_LABEL), addNoteFile);
router.get("/credit-notes/:id/files/:fileId", authorize("CSM", "ADMIN", "ACCOUNTS"), getNoteFile);
router.delete("/credit-notes/:id/files/:fileId", authorize("CSM", "ADMIN", "ACCOUNTS"), removeNoteFile);
router.put("/bill-papers", authorize("ACCOUNTS", "ADMIN"), setBillPapers);
router.get("/close-requests", authorize("ACCOUNTS", "ADMIN"), listCloseRequests);
router.post("/close-requests/:id/approve", authorize("ADMIN"), approveCloseRequest);
router.post("/close-requests/:id/reject", authorize("ADMIN"), rejectCloseRequest);

router.post("/:id/advance", authorize("ADMIN"), financeDecision("advance"));
router.post("/:id/cash-review", authorize("ACCOUNTS"), financeDecision("cash"));

export default router;
