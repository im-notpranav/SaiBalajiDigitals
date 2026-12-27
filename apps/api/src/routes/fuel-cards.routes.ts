import { Router } from "express";
import { createFuelCard, listFuelCards, updateFuelCard } from "../controllers/fuel-cards.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Fuel credit cards (owner, 2026-12-27): kept by the Admin and Cost Control. */
const router = Router();

router.use(authenticate);
router.get("/", authorize("ADMIN", "COST_CONTROL_MANAGER", "OPERATION_MANAGER"), listFuelCards);
router.post("/", authorize("ADMIN", "COST_CONTROL_MANAGER"), createFuelCard);
router.patch("/:id", authorize("ADMIN", "COST_CONTROL_MANAGER"), updateFuelCard);

export default router;
