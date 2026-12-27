import { Router } from "express";
import {
  addFollowUp,
  addMessage,
  assignLead,
  checkMobile,
  createLead,
  getLead,
  getLeadSettings,
  leadOptions,
  leadSummary,
  listLeads,
  loseLead,
  reopenLead,
  requestRecce,
  updateLead,
  updateLeadSettings,
} from "../controllers/leads.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/**
 * Leads (owner, 2026-12-27). Who sees which lead is decided per lead in utils/leads.ts
 * (leadScope). The Operations Head reads as the Admin and may only assign and write in the chat.
 */
const router = Router();

router.use(authenticate);
router.use(authorize("TELECALLER", "CSM", "ADMIN"));

router.get("/options", leadOptions);
router.get("/check-mobile", authorize("TELECALLER", "ADMIN"), checkMobile);
router.get("/summary", leadSummary);
router.get("/settings", authorize("ADMIN"), getLeadSettings);
router.put("/settings", authorize("ADMIN"), updateLeadSettings);
router.get("/", listLeads);
router.post("/", authorize("TELECALLER", "ADMIN"), createLead);
router.get("/:id", getLead);
router.put("/:id", authorize("TELECALLER", "ADMIN"), updateLead);
router.post("/:id/assign", authorize("TELECALLER", "ADMIN"), assignLead);
router.post("/:id/follow-ups", authorize("CSM", "ADMIN"), addFollowUp);
router.post("/:id/recce", authorize("CSM", "ADMIN"), requestRecce);
router.post("/:id/lost", authorize("CSM", "ADMIN"), loseLead);
router.post("/:id/reopen", authorize("TELECALLER", "ADMIN"), reopenLead);
router.post("/:id/messages", addMessage);

export default router;
