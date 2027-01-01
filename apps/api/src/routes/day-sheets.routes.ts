import { Router } from "express";
import { addDaySheetEntry, addGivenJob, addMonthlyJob, deleteMonthlyJob, listGivenJobs, markDaySheetRow, updateMonthlyJob, daySheetPeople, deleteDaySheetEntry, getDaySheet, setDaySheetRemark, setOrderWorkDetails, updateDaySheetEntry, withdrawGivenJob } from "../controllers/day-sheets.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Day sheets: everyone writes their own; Admin and OM read anyone's, and the Admin gives jobs. */
const router = Router();

router.use(authenticate);

router.get("/people", authorize("ADMIN", "OPERATION_MANAGER"), daySheetPeople);
router.get("/", getDaySheet);
router.post("/", addDaySheetEntry);
router.put("/remark", setDaySheetRemark);
router.put("/mark", markDaySheetRow);
router.get("/given", authorize("ADMIN"), listGivenJobs);
router.post("/given", authorize("ADMIN"), addGivenJob);
router.delete("/given/:batch", authorize("ADMIN"), withdrawGivenJob);
router.post("/monthly", addMonthlyJob);
router.patch("/monthly/:id", updateMonthlyJob);
router.delete("/monthly/:id", deleteMonthlyJob);
router.put("/orders/:id/work", authorize("ADMIN", "CSM"), setOrderWorkDetails);
router.patch("/:id", updateDaySheetEntry);
router.delete("/:id", deleteDaySheetEntry);

export default router;
