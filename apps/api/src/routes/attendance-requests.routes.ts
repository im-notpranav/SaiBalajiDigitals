import { Router } from "express";
import { approveAttendance, askAttendance, cancelAttendance, listAttendanceRequests, myAttendanceRequests, rejectAttendance } from "../controllers/attendance-requests.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** A client login is refused before it gets here (auth.middleware.ts). Corrections of a day, and leave of office staff: anyone asks, only the Admin approves (owner, 2027-01-01). */
const router = Router();
router.use(authenticate);

router.get("/mine", myAttendanceRequests);
router.get("/", authorize("ADMIN", "COST_CONTROL_MANAGER"), listAttendanceRequests);
router.post("/", askAttendance);
router.post("/:id/approve", authorize("ADMIN"), approveAttendance);
router.post("/:id/reject", authorize("ADMIN"), rejectAttendance);
router.post("/:id/cancel", cancelAttendance);

export default router;
