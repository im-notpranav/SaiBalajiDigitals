import { Router } from "express";
import { attendancePhoto, attendanceReport, attendanceReportExcel, attendanceToFix, dailyAttendance, dailyAttendanceExcel, dayBlocksExcel, dayReportExcel, FIELD_STAFF, listAttendance, logIn, logOut, myAttendance, overtimeIn, overtimeOut, personDays, reviewAttendance, shareDaily } from "../controllers/attendance.controller";
import { getTiming, savePersonTiming, saveTiming } from "../controllers/attendance-timing.controller";
import { machineDay, machineMonth, machineMonthExcel, machineSetup, saveLinks, saveList, saveMachine } from "../controllers/bio.controller";
import { trackCode } from "../controllers/tracking.controller";
import { recceAddress } from "../controllers/recce.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

/** Login and logout of field staff (2026-12-22) and of CSMs (2026-12-30). The Operations Head reads; auth.middleware refuses its changes. */
const router = Router();
const OFFICE = ["COST_CONTROL_MANAGER", "OPERATION_MANAGER", "ADMIN", "OPERATIONS_HEAD"] as const;
const photo = rawUpload(5 * 1024 * 1024, "5 MB");

router.use(authenticate);

router.get("/mine", authorize(...FIELD_STAFF, "CSM"), myAttendance);
router.get("/address", authorize(...FIELD_STAFF, "CSM"), recceAddress);
router.post("/in", authorize(...FIELD_STAFF, "CSM"), photo, logIn);
router.post("/out", authorize(...FIELD_STAFF, "CSM"), photo, logOut);
router.post("/overtime/in", authorize(...FIELD_STAFF), photo, overtimeIn);
router.post("/overtime/out", authorize(...FIELD_STAFF), photo, overtimeOut);
// Starts location on duty in the Android app (2026-12-24).
router.post("/track/code", authorize(...FIELD_STAFF), trackCode);
router.get("/", authorize(...OFFICE), listAttendance);
router.get("/report", authorize(...OFFICE), attendanceReport);
router.get("/report/excel", authorize(...OFFICE), attendanceReportExcel);
router.get("/to-fix", authorize(...OFFICE), attendanceToFix);
router.get("/days", authorize(...OFFICE), personDays);
router.get("/daily", authorize(...OFFICE), dailyAttendance);
router.get("/daily/blocks/excel", authorize(...OFFICE), dayBlocksExcel);
// Cost Control sends the day's report to WhatsApp each morning (owner, 2027-01-02).
router.post("/daily/shared", authorize("COST_CONTROL_MANAGER", "ADMIN"), shareDaily);
router.get("/daily/excel", authorize(...OFFICE), dailyAttendanceExcel);
router.get("/daily/report/excel", authorize(...OFFICE), dayReportExcel);
// The office timing by role, and of people with their own (owner, 2027-01-02).
router.get("/timing", authorize(...OFFICE), getTiming);
router.put("/timing", authorize("ADMIN"), saveTiming);
router.put("/timing/people/:id", authorize("ADMIN"), savePersonTiming);
// Punches from the BioMax machines (owner, 2026-12-31). Cost Control and the Admin say whose number is whose.
router.get("/machine", authorize(...OFFICE), machineDay);
router.get("/machine/month", authorize(...OFFICE), machineMonth);
router.get("/machine/month/excel", authorize(...OFFICE), machineMonthExcel);
router.get("/machine/setup", authorize("COST_CONTROL_MANAGER", "ADMIN"), machineSetup);
router.post("/machine/setup/people", authorize("COST_CONTROL_MANAGER", "ADMIN"), saveList);
router.put("/machine/setup/links", authorize("COST_CONTROL_MANAGER", "ADMIN"), saveLinks);
router.patch("/machine/:id", authorize("COST_CONTROL_MANAGER", "ADMIN"), saveMachine);
router.get("/:id/photo/:kind", authorize(...FIELD_STAFF, "CSM", ...OFFICE), attendancePhoto);
router.post("/:id/review", authorize("COST_CONTROL_MANAGER", "OPERATION_MANAGER", "ADMIN"), reviewAttendance);

export default router;
