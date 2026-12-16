import { Router } from "express";
import { listLogins, myOrder, myOrders, saveLogin } from "../controllers/client-portal.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The client dashboard (CLIENT logins) and the Admin's list of those logins (2026-12-16). */
const router = Router();

router.use(authenticate);

router.get("/orders", authorize("CLIENT"), myOrders);
router.get("/orders/:id", authorize("CLIENT"), myOrder);

router.get("/logins", authorize("ADMIN"), listLogins);
router.post("/logins", authorize("ADMIN"), saveLogin);
router.put("/logins/:id", authorize("ADMIN"), saveLogin);

export default router;
