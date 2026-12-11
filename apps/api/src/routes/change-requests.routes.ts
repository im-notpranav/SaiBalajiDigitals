import { Router } from "express";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";
import { approveChangeRequest, cancelChangeRequest, changeRequestCount, changeRequestQueue, changeRequestView, rejectChangeRequest } from "../controllers/change-requests.controller";

/** The admin's Change Requests queue, and a CSM withdrawing their own request. */
const router = Router();
router.use(authenticate);
// The queue and compare view show rates and amounts: Admin only since D2.
router.get("/", authorize("ADMIN"), changeRequestQueue);
router.get("/count", authorize("ADMIN"), cacheResponse(30_000, "role"), changeRequestCount);
router.get("/view/:source/:id", authorize("ADMIN"), changeRequestView);
router.post("/:id/approve", authorize("ADMIN"), approveChangeRequest);
router.post("/:id/reject", authorize("ADMIN"), rejectChangeRequest);
router.post("/:id/cancel", authorize("CSM", "ADMIN"), cancelChangeRequest);

export default router;
