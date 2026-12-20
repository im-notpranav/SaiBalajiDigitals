import { Router } from "express";
import { createFuelFill, deleteFuelFill, listFuel, listFuelVehicles } from "../controllers/fuel.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Driver fuel log (2026-12-20). The Operations Head reads; auth.middleware refuses its changes. */
const router = Router();

router.use(authenticate);
router.use(authorize("DRIVER", "ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD"));

router.get("/vehicles", listFuelVehicles);
router.get("/", listFuel);
router.post("/", createFuelFill);
router.delete("/:id", deleteFuelFill);

export default router;
