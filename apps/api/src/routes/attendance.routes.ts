import { Router } from "express";
import { attendancePhoto, FIELD_STAFF, listAttendance, logIn, logOut, myAttendance, reviewAttendance } from "../controllers/attendance.controller";
import { trackCode } from "../controllers/tracking.controller";
import { recceAddress } from "../controllers/recce.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

/** Login and logout of field staff (2026-12-22). The Operations Head reads; auth.middleware refuses its changes. */
const router = Router();
const OFFICE = ["COST_CONTROL_MANAGER", "ADMIN", "OPERATIONS_HEAD"] as const;
const photo = rawUpload(5 * 1024 * 1024, "5 MB");

router.use(authenticate);

router.get("/mine", authorize(...FIELD_STAFF), myAttendance);
router.get("/address", authorize(...FIELD_STAFF), recceAddress);
router.post("/in", authorize(...FIELD_STAFF), photo, logIn);
router.post("/out", authorize(...FIELD_STAFF), photo, logOut);
// Starts location on duty in the Android app (2026-12-24).
router.post("/track/code", authorize(...FIELD_STAFF), trackCode);
router.get("/", authorize(...OFFICE), listAttendance);
router.get("/:id/photo/:kind", authorize(...FIELD_STAFF, ...OFFICE), attendancePhoto);
router.post("/:id/review", authorize("COST_CONTROL_MANAGER"), reviewAttendance);

export default router;
