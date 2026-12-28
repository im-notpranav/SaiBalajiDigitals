import { Router } from "express";
import { createFuelFill, deleteFuelFill, fuelPhoto, listFuel, listFuelVehicles } from "../controllers/fuel.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Fuel refills (2026-12-20, photos 2026-12-28). The Operations Head reads; auth.middleware refuses its changes. */
const router = Router();

router.use(authenticate);
router.use(authorize("DRIVER", "ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD"));

router.get("/vehicles", listFuelVehicles);
router.get("/", listFuel);
router.post("/", createFuelFill);
router.get("/:id/photo/:kind", fuelPhoto);
router.delete("/:id", deleteFuelFill);

export default router;
