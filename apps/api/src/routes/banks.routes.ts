import { Router } from "express";
import { addMoneyIn, approveBank, archiveBank, createBank, listBankEntries, listBanks, rejectBank, restoreBank, setBalances, updateBank } from "../controllers/banks.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Company bank accounts: the Admin keeps them, Cost Control picks from them and may ask for more. */
const router = Router();

router.use(authenticate);
router.get("/", authorize("ADMIN", "COST_CONTROL_MANAGER"), listBanks);
router.post("/", authorize("ADMIN", "COST_CONTROL_MANAGER"), createBank);
// What is in each bank (2026-12-24): typed in by Cost Control, moved by every payment.
router.put("/balances", authorize("ADMIN", "COST_CONTROL_MANAGER"), setBalances);
router.post("/:id/money-in", authorize("ADMIN", "COST_CONTROL_MANAGER"), addMoneyIn);
router.get("/:id/entries", authorize("ADMIN", "COST_CONTROL_MANAGER"), listBankEntries);
router.patch("/:id", authorize("ADMIN"), updateBank);
router.post("/:id/approve", authorize("ADMIN"), approveBank);
router.post("/:id/reject", authorize("ADMIN"), rejectBank);
router.post("/:id/archive", authorize("ADMIN"), archiveBank);
router.post("/:id/restore", authorize("ADMIN"), restoreBank);

export default router;
