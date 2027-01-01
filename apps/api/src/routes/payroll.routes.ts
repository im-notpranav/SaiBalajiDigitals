import { Router, type NextFunction, type Request, type Response } from "express";
import * as pay from "../controllers/payroll.controller";
import * as mine from "../controllers/my-pay.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Payroll (owner, 2026-12-30). Salaries are seen by the Admin, Cost Control and the Accountant alone. */
const router = Router();
const ADMIN = authorize("ADMIN");
const CCM = authorize("COST_CONTROL_MANAGER");
const PREPARE = authorize("COST_CONTROL_MANAGER", "ADMIN");

/** The Operations Head reads as the Admin elsewhere; pay is not theirs to see. */
const notViewOnly = (req: Request, res: Response, next: NextFunction) =>
  req.user!.view_only ? res.status(403).json({ message: "Salaries are seen by the Admin, Cost Control and the Accountant only." }) : next();

router.use(authenticate, authorize("ADMIN", "COST_CONTROL_MANAGER", "ACCOUNTS"), notViewOnly);

router.get("/people", pay.listPeople);
router.put("/people/:id", ADMIN, pay.saveProfile);
router.put("/salaries", ADMIN, pay.saveSalaries);

router.get("/months", pay.listMonths);
router.get("/months/:month", pay.getMonth);
router.get("/months/:month/payslips", pay.downloadSlips);
router.get("/months/:month/excel", pay.downloadSheet);
router.post("/months/:month/send", PREPARE, pay.sendMonth);
router.post("/months/:month/return", ADMIN, pay.returnMonth);
router.post("/months/:month/approve", ADMIN, pay.approveMonth);
router.post("/months/:month/reopen", ADMIN, pay.reopenMonth);
router.post("/months/:month/adjustments", ADMIN, pay.addAdjustment);
router.delete("/adjustments/:id", ADMIN, pay.removeAdjustment);
router.get("/months/:month/messages/:userId", ADMIN, pay.listMessages);
router.post("/months/:month/messages/:userId", ADMIN, pay.answerMessage);
router.post("/payslips/pay", CCM, pay.paySlips);

router.get("/advances", pay.listAdvances);
router.post("/advances/:id/decision", ADMIN, pay.decideAdvance);
router.post("/advances/:id/pay", CCM, pay.payAdvance);

router.get("/loans/:userId", pay.personLoan);
router.post("/loans", CCM, pay.addLoan);
router.delete("/loans/entries/:id", CCM, pay.removeLoan);

router.get("/settings", pay.getPaySettings);
router.put("/settings", ADMIN, pay.savePaySettings);

/** Everyone's own pay. Client logins are refused by `authenticate`. */
export const myPayRoutes = Router();
myPayRoutes.use(authenticate);
myPayRoutes.get("/", mine.myPay);
myPayRoutes.get("/payslips/:month", mine.myPayslip);
myPayRoutes.post("/advances", mine.askAdvance);
myPayRoutes.post("/advances/:id/cancel", mine.cancelAdvance);
myPayRoutes.post("/messages", mine.askAboutPay);

export default router;
