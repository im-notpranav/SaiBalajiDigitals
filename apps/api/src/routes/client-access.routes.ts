import { Router } from "express";
import {
  askClientAccess,
  cancelClientAccess,
  decideClientAccess,
  listBorrowableClients,
  listClientAccess,
} from "../controllers/client-access.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Borrowing another CSM's client for one order (2026-12-20). */
const router = Router();

router.use(authenticate);
router.get("/", authorize("CSM", "ADMIN", "OPERATIONS_HEAD"), listClientAccess);
router.get("/clients", authorize("CSM"), listBorrowableClients);
router.post("/", authorize("CSM"), askClientAccess);
router.post("/:id/approve", authorize("CSM", "ADMIN", "OPERATIONS_HEAD"), decideClientAccess(true));
router.post("/:id/reject", authorize("CSM", "ADMIN", "OPERATIONS_HEAD"), decideClientAccess(false));
router.post("/:id/cancel", authorize("CSM"), cancelClientAccess);

export default router;
