import { Router } from "express";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";
import { approvalQueue, creditNoteFile, decide, listPermissions, myApprovals, paymentFile, setPermissions, storedNames } from "../controllers/approvals.controller";

/**
 * Requests decided by the Operations Head and anyone given a kind (owner, 2026-12-27). Open to
 * every signed-in role: what a person may see and decide is worked out per request from their
 * permissions, in the controller.
 */
const router = Router();
router.use(authenticate);

router.get("/permissions", authorize("ADMIN"), listPermissions);
router.put("/permissions", authorize("ADMIN"), requireSuperAdmin, setPermissions);

router.get("/mine", myApprovals);
router.get("/queue", approvalQueue);
router.get("/names/:kind(clients|media|locations)", storedNames);
router.get("/payment/:id/files/:fileId", paymentFile);
router.get("/credit_note/:id/files/:fileId", creditNoteFile);
router.post("/:source/:id/approve", decide(true));
router.post("/:source/:id/reject", decide(false));

export default router;
