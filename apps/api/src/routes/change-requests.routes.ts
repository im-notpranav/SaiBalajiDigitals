import { Router } from "express";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { sendBackAdjustment, sendBackCloseShort, sendBackLineRemark } from "../controllers/send-back.controller";
import { approveChangeRequest, cancelChangeRequest, changeRequestQueue, changeRequestView, rejectChangeRequest } from "../controllers/change-requests.controller";

/** The admin's Change Requests queue, and a CSM withdrawing their own request. */
const router = Router();
router.use(authenticate);
// The queue and compare view show rates and amounts: Admin only since D2.
router.get("/", authorize("ADMIN"), changeRequestQueue);
router.get("/view/:source/:id", authorize("ADMIN"), changeRequestView);
// Send Back of the requests whose own reject is not in this queue's controller (owner, 2027-01-01).
router.post("/adjustment/:id/send-back", authorize("ADMIN"), sendBackAdjustment);
router.post("/line_remark/:id/send-back", authorize("ADMIN"), sendBackLineRemark);
router.post("/close_short/:id/send-back", authorize("ADMIN"), sendBackCloseShort);
router.post("/:id/approve", authorize("ADMIN"), approveChangeRequest);
router.post("/:id/reject", authorize("ADMIN"), rejectChangeRequest);
router.post("/:id/cancel", authorize("CSM", "ADMIN"), cancelChangeRequest);

export default router;
