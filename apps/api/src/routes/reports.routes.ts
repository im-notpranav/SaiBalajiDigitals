import { Router, type NextFunction, type Request, type Response } from "express";
import { exportProfit, exportRegister, getOrderExpenses, getProfit, getProfitOrder, getRegister, getRegisterOrder } from "../controllers/registers.controller";
import { exportReport, getReport, getReportOptions } from "../controllers/reports.controller";
import { authenticate, denyReadOnlyMutations, requireSuperAdmin } from "../middlewares/auth.middleware";

/** Read-only. Each tab checks its own roles: see REPORT_TABS in the controller. */
const router = Router();

router.use(authenticate);
router.use(denyReadOnlyMutations);

// The new registers (owner, 2026-12-28). Profit & Loss is the Super Admin's alone, and no browser
// or proxy keeps a copy of it.
const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};
router.use("/profit", requireSuperAdmin, noStore);
router.get("/profit", getProfit);
router.get("/profit/export", exportProfit);
router.get("/profit/order/:id", getProfitOrder);
router.get("/register/order/:id", getRegisterOrder);
// Admins only: the Operations Head, who reads as one elsewhere, has the payments on the order already.
router.get("/order-expenses/:id", (req, res, next) => (req.user!.view_only ? res.status(403).json({ message: "You don't have access to this." }) : next()), noStore, getOrderExpenses);
router.get("/register/:name/export", exportRegister);
router.get("/register/:name", getRegister);

router.get("/options", getReportOptions);
router.get("/:tab/export", exportReport);
router.get("/:tab", getReport);

export default router;
