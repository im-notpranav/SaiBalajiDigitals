import { rawUpload } from "../middlewares/raw-upload";
import { Router } from "express";
import { confirmLink, unresolved, exportLogins, importLogins, listLogins, myOrder, myOrders, saveLogin } from "../controllers/client-portal.controller";
import { askForBill, myBilling, myPayments } from "../controllers/client-billing.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The client dashboard (CLIENT logins) and the Admin's list of those logins (2026-12-16). */
const router = Router();

router.use(authenticate);

router.get("/orders", authorize("CLIENT"), myOrders);
// Before /orders/:id. All of a client's routes sit under /orders, which is what auth.middleware lets through.
router.get("/orders/billing", authorize("CLIENT"), myBilling);
router.get("/orders/payments", authorize("CLIENT"), myPayments);
router.post("/orders/:id/request-bill", authorize("CLIENT"), askForBill);
router.get("/orders/:id", authorize("CLIENT"), myOrder);

router.get("/logins", authorize("ADMIN"), listLogins);
router.post("/logins", authorize("ADMIN"), saveLogin);
router.put("/logins/:id", authorize("ADMIN"), saveLogin);

router.get("/export",authorize("ADMIN"),exportLogins);
router.post("/import",authorize("ADMIN"),rawUpload(5*1024*1024,"5 MB"), importLogins);
router.get("/unlinked",authorize("ADMIN"),unresolved);
router.post("/unlinked/:id",authorize("ADMIN"),confirmLink);
export default router;
