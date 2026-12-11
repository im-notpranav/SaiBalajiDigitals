import { Router } from "express";
import { approveLumpSum, askLumpSum, listLumpSums, rejectLumpSum } from "../controllers/lump-sum.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Lump-sum orders (D17): a CSM asks, the admin approves and the order is made. */
const router = Router();

router.use(authenticate);

router.get("/", authorize("ADMIN", "CSM"), listLumpSums);
router.post("/", authorize("ADMIN", "CSM"), askLumpSum);
router.post("/:id/approve", authorize("ADMIN"), approveLumpSum);
router.post("/:id/reject", authorize("ADMIN"), rejectLumpSum);

export default router;
