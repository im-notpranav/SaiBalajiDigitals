import { Router } from "express";
import { getAuditLog, getLossReport, getOverdueReport } from "../controllers/admin.controller";
import { authenticate, authorize , denyReadOnlyMutations } from "../middlewares/auth.middleware";

import { getApprovalAlerts, getDelayLimits, getOrderSequence, getPaymentSettings, getTrackingSetting, updateApprovalAlerts, updateDelayLimits, updateOrderSequence, updatePaymentSettings, updateTrackingSetting } from "../controllers/settings.controller";
import { listGeneralExpenses, nameGeneralExpense } from "../controllers/general-expenses.controller";

const router = Router();

router.use(authenticate);
// Operation Manager may read every admin report; denyReadOnlyMutations blocks their writes.
router.use(denyReadOnlyMutations);
router.use(authorize("ADMIN", "OPERATION_MANAGER"));

// Audit, loss and overdue figures are the Admin's: the Production Manager sees no money (D2).
router.get("/audit-log", authorize("ADMIN"), getAuditLog);
router.get("/order-sequence", getOrderSequence);
router.put("/order-sequence", updateOrderSequence);
router.get("/loss-report", authorize("ADMIN"), getLossReport);
router.get("/overdue", authorize("ADMIN"), getOverdueReport);
router.get("/payment-settings", authorize("ADMIN"), getPaymentSettings);
router.put("/payment-settings", authorize("ADMIN"), updatePaymentSettings);
router.get("/approval-alerts", authorize("ADMIN"), getApprovalAlerts);
router.put("/approval-alerts", authorize("ADMIN"), updateApprovalAlerts);
router.get("/general-expenses", authorize("ADMIN"), listGeneralExpenses);
router.put("/general-expenses/:id", authorize("ADMIN"), nameGeneralExpense);
router.get("/tracking", authorize("ADMIN"), getTrackingSetting);
router.put("/tracking", authorize("ADMIN"), updateTrackingSetting);
router.get("/delay-limits", getDelayLimits);
router.put("/delay-limits", authorize("ADMIN"), updateDelayLimits);

export default router;
