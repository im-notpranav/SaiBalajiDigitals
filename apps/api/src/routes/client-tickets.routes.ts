import { Router } from "express";
import {
  acceptTicket,
  askDecline,
  assignTicket,
  declineTicket,
  editTicket,
  getTicket,
  getTicketSettings,
  keepTicket,
  listTickets,
  officeMessage,
  resolveTicket,
  ticketCounts,
  ticketOptions,
  ticketPhoto,
  ticketRecce,
  updateTicketSettings,
} from "../controllers/client-tickets.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/**
 * Our side of client requests and complaints (owner, 2026-12-27). Who sees which is decided per
 * row in utils/client-tickets.ts (ticketScope): a complaint opens for the Super Admin alone. The
 * Operations Head reads the requests as an Admin and changes nothing. The client's side is in
 * client-portal.routes.ts.
 */
const router = Router();

router.use(authenticate);
router.use(authorize("CSM", "ADMIN"));

router.get("/options", ticketOptions);
router.get("/counts", ticketCounts);
router.get("/settings", authorize("ADMIN"), getTicketSettings);
router.put("/settings", authorize("ADMIN"), updateTicketSettings);
router.get("/", listTickets);
router.get("/:id", getTicket);
router.get("/:id/photos/:photoId", ticketPhoto);
router.post("/:id/messages", officeMessage);
router.post("/:id/edit", editTicket);
router.post("/:id/accept", acceptTicket);
router.post("/:id/resolve", resolveTicket);
router.post("/:id/recce", ticketRecce);
router.post("/:id/ask-decline", authorize("CSM"), askDecline);
router.post("/:id/decline", authorize("ADMIN"), declineTicket);
router.post("/:id/keep", authorize("ADMIN"), keepTicket);
router.post("/:id/assign", authorize("ADMIN"), assignTicket);

export default router;
