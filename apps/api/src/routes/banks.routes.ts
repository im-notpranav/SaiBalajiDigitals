import { Router } from "express";
import { approveBank, archiveBank, createBank, listBanks, rejectBank, restoreBank, updateBank } from "../controllers/banks.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Company bank accounts: the Admin keeps them, Cost Control picks from them and may ask for more. */
const router = Router();

router.use(authenticate);
router.get("/", authorize("ADMIN", "COST_CONTROL_MANAGER"), listBanks);
router.post("/", authorize("ADMIN", "COST_CONTROL_MANAGER"), createBank);
router.patch("/:id", authorize("ADMIN"), updateBank);
router.post("/:id/approve", authorize("ADMIN"), approveBank);
router.post("/:id/reject", authorize("ADMIN"), rejectBank);
router.post("/:id/archive", authorize("ADMIN"), archiveBank);
router.post("/:id/restore", authorize("ADMIN"), restoreBank);

export default router;
