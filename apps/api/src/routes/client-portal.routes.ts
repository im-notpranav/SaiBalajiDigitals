import { rawUpload } from "../middlewares/raw-upload";
import { Router } from "express";
import { confirmLink, unresolved, exportLogins, importLogins, listLogins, myOrder, myOrders, saveLogin } from "../controllers/client-portal.controller";
import { askForBill, myBilling, myPayments } from "../controllers/client-billing.controller";
import { addTicketPhoto, cancelTicket, createTicket, myTicket, myTicketMessage, myTicketOptions, myTicketPhoto, myTickets, reopenTicket } from "../controllers/client-tickets.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The client dashboard (CLIENT logins) and the Admin's list of those logins (2026-12-16). */
const router = Router();

router.use(authenticate);

router.get("/orders", authorize("CLIENT"), myOrders);
// Before /orders/:id. A client's routes sit under /orders and /requests, which is what auth.middleware lets through.
router.get("/orders/billing", authorize("CLIENT"), myBilling);
router.get("/orders/payments", authorize("CLIENT"), myPayments);
router.post("/orders/:id/request-bill", authorize("CLIENT"), askForBill);
router.get("/orders/:id", authorize("CLIENT"), myOrder);

// Requests and complaints (owner, 2026-12-27); our side of them is client-tickets.routes.ts.
router.get("/requests", authorize("CLIENT"), myTickets);
router.post("/requests", authorize("CLIENT"), createTicket);
router.get("/requests/options", authorize("CLIENT"), myTicketOptions);
router.get("/requests/:id", authorize("CLIENT"), myTicket);
router.post("/requests/:id/photos", authorize("CLIENT"), rawUpload(5 * 1024 * 1024, "5 MB"), addTicketPhoto);
router.get("/requests/:id/photos/:photoId", authorize("CLIENT"), myTicketPhoto);
router.post("/requests/:id/messages", authorize("CLIENT"), myTicketMessage);
router.post("/requests/:id/cancel", authorize("CLIENT"), cancelTicket);
router.post("/requests/:id/reopen", authorize("CLIENT"), reopenTicket);

router.get("/logins", authorize("ADMIN"), listLogins);
router.post("/logins", authorize("ADMIN"), saveLogin);
router.put("/logins/:id", authorize("ADMIN"), saveLogin);

router.get("/export",authorize("ADMIN"),exportLogins);
router.post("/import",authorize("ADMIN"),rawUpload(5*1024*1024,"5 MB"), importLogins);
router.get("/unlinked",authorize("ADMIN"),unresolved);
router.post("/unlinked/:id",authorize("ADMIN"),confirmLink);
export default router;
