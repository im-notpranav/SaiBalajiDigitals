import { Router } from "express";
import { addDaySheetEntry, addGivenJob, addMonthlyJob, deleteMonthlyJob, jobReceivers, listGivenJobs, putBackDaySheetEntry, updateMonthlyJob, daySheetPeople, deleteDaySheetEntry, getDaySheet, setDaySheetRemark, setOrderWorkDetails, updateDaySheetEntry, withdrawGivenJob } from "../controllers/day-sheets.controller";
import { listDaySheetGroups, setDaySheetGroup } from "../controllers/day-sheet-groups.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Day sheets: everyone writes their own; Admin and OM read anyone's, and the Admin and the Accountant give jobs. */
const router = Router();

router.use(authenticate);

router.get("/people", authorize("ADMIN", "OPERATION_MANAGER"), daySheetPeople);
router.get("/", getDaySheet);
router.post("/", addDaySheetEntry);
router.put("/remark", setDaySheetRemark);
router.put("/put-back", putBackDaySheetEntry);
router.get("/receivers", authorize("ADMIN", "ACCOUNTS"), jobReceivers);
router.get("/groups", authorize("ADMIN"), listDaySheetGroups);
router.put("/groups", authorize("ADMIN"), setDaySheetGroup);
router.get("/given", authorize("ADMIN", "ACCOUNTS"), listGivenJobs);
router.post("/given", authorize("ADMIN", "ACCOUNTS"), addGivenJob);
router.delete("/given/:batch", authorize("ADMIN", "ACCOUNTS"), withdrawGivenJob);
router.post("/monthly", addMonthlyJob);
router.patch("/monthly/:id", updateMonthlyJob);
router.delete("/monthly/:id", deleteMonthlyJob);
router.put("/orders/:id/work", authorize("ADMIN", "CSM"), setOrderWorkDetails);
router.patch("/:id", updateDaySheetEntry);
router.delete("/:id", deleteDaySheetEntry);

export default router;
