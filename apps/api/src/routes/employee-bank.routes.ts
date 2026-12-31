import { Router } from "express";
import { getEmployeeBank, listEmployeeBanks, saveEmployeeBank } from "../controllers/employee-bank.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Bank details and payment QR of every employee (owner, 2026-12-31). */
const router = Router();

router.use(authenticate);
router.get("/", authorize("ADMIN", "COST_CONTROL_MANAGER", "CSM"), listEmployeeBanks);
router.get("/:userId", authorize("ADMIN", "COST_CONTROL_MANAGER"), getEmployeeBank);
router.put("/:userId", authorize("ADMIN", "COST_CONTROL_MANAGER"), saveEmployeeBank);

export default router;
