import { Router } from "express";
import {
  acceptExpense,
  allowOneMore,
  approveAndPay,
  blockedUsers,
  createRequest,
  myBillBlock,
  dashboard,
  downloadAttachment,
  getRequest,
  listRequests,
  orderOptions,
  payExtra,
  recordReturn,
  removeAttachment,
  returnExpense,
  sendExpense,
  setAudit,
  transition,
  uploadAttachment,
} from "../controllers/payment-requests.controller";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { PAYMENT_ROLES, REQUESTER_ROLES, REVIEWER_ROLES } from "../utils/payment-workflow";
import { MAX_FILE_BYTES, MAX_FILE_LABEL } from "../utils/payment-files";

/**
 * Payment requests. Requesters (CSMs, field staff) raise and follow their own; the Admin
 * and the Cost Control Manager review, pay and close. Who may take each action on which
 * request is decided per request in utils/payment-workflow.ts, not here.
 */
const router = Router();

router.use(authenticate);
router.use(authorize(...PAYMENT_ROLES));

// Fixed paths first, so they are not taken for a request id.
router.get("/order-options", authorize(...REQUESTER_ROLES), orderOptions);
router.get("/dashboard", authorize(...REVIEWER_ROLES), dashboard);

// Bill block (D11): a requester's own state, and the Admin's list and one-more allowance.
router.get("/bill-block", authorize(...REQUESTER_ROLES), myBillBlock);
router.get("/bill-block/users", authorize("ADMIN"), blockedUsers);
router.post("/bill-block/:userId/allow", authorize("ADMIN"), allowOneMore);
router.get("/", listRequests);
router.post("/", authorize(...REQUESTER_ROLES), createRequest);
router.get("/:id", getRequest);
router.post("/:id/approve", transition("APPROVE"));
router.post("/:id/approve-and-pay", authorize(...REVIEWER_ROLES), approveAndPay);
router.post("/:id/reject", transition("REJECT"));
router.post("/:id/return", transition("RETURN"));
router.post("/:id/resubmit", transition("RESUBMIT"));
router.post("/:id/cancel", transition("CANCEL"));
router.post("/:id/mark-paid", transition("MARK_PAID"));
router.post("/:id/close", transition("CLOSE"));
router.post("/:id/expense", sendExpense);
router.post("/:id/expense/accept", authorize(...REVIEWER_ROLES), acceptExpense);
router.post("/:id/expense/return", authorize(...REVIEWER_ROLES), returnExpense);

router.put("/:id/audit", requireSuperAdmin, setAudit);

router.post("/:id/extra", authorize(...REVIEWER_ROLES), payExtra);
router.post("/:id/returned", authorize(...REVIEWER_ROLES), recordReturn);

router.post("/:id/attachments", rawUpload(MAX_FILE_BYTES, MAX_FILE_LABEL), uploadAttachment);
router.get("/:id/attachments/:fileId", downloadAttachment);
router.delete("/:id/attachments/:fileId", removeAttachment);

export default router;
