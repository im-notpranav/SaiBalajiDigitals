import { Router } from "express";
import { listEmails, retryEmail } from "../controllers/client-emails.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The log of every email: Admin only. */
const router = Router();
router.use(authenticate);
router.use(authorize("ADMIN"));
router.get("/", listEmails);
router.post("/:id/retry", retryEmail);
export default router;
