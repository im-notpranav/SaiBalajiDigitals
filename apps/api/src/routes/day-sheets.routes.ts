import { Router } from "express";
import { addDaySheetEntry, addMonthlyJob, deleteMonthlyJob, updateMonthlyJob, daySheetPeople, deleteDaySheetEntry, getDaySheet, setDaySheetRemark, setOrderWorkDetails, updateDaySheetEntry } from "../controllers/day-sheets.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Day sheets: everyone writes their own; Admin and OM read anyone's. */
const router = Router();

router.use(authenticate);

router.get("/people", authorize("ADMIN", "OPERATION_MANAGER"), daySheetPeople);
router.get("/", getDaySheet);
router.post("/", addDaySheetEntry);
router.put("/remark", setDaySheetRemark);
router.post("/monthly", addMonthlyJob);
router.patch("/monthly/:id", updateMonthlyJob);
router.delete("/monthly/:id", deleteMonthlyJob);
router.put("/orders/:id/work", authorize("ADMIN", "CSM"), setOrderWorkDetails);
router.patch("/:id", updateDaySheetEntry);
router.delete("/:id", deleteDaySheetEntry);

export default router;
