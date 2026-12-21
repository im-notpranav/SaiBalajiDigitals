import { rawUpload } from "../middlewares/raw-upload";
import { Router } from "express";
import { confirmLink, unresolved, exportLogins, importLogins, listLogins, myOrder, myOrders, saveLogin } from "../controllers/client-portal.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** The client dashboard (CLIENT logins) and the Admin's list of those logins (2026-12-16). */
const router = Router();

router.use(authenticate);

router.get("/orders", authorize("CLIENT"), myOrders);
router.get("/orders/:id", authorize("CLIENT"), myOrder);

router.get("/logins", authorize("ADMIN"), listLogins);
router.post("/logins", authorize("ADMIN"), saveLogin);
router.put("/logins/:id", authorize("ADMIN"), saveLogin);

router.get("/export",authorize("ADMIN"),exportLogins);
router.post("/import",authorize("ADMIN"),rawUpload(5*1024*1024,"5 MB"), importLogins);
router.get("/unlinked",authorize("ADMIN"),unresolved);
router.post("/unlinked/:id",authorize("ADMIN"),confirmLink);
export default router;
