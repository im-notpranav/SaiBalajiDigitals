import type { Request, Response } from "express";
import { orderExpenses, orderProfit, profitAndLoss } from "../services/profit";
import { attendanceRegister, closedRegister, isMonth, orderLines, orderRegister, receivables, unbilledWork, type Register, type RegisterFilters } from "../services/registers";
import { workbook } from "../services/styled-xlsx";
import { withBranchSheets } from "../utils/branch-tags";
import { fyRangeQuery } from "../utils/fy";
import { parseRange, RangeError400, todayIst } from "../utils/report-range";

/**
 * GET /api/reports/register/:name and its /export (owner, 2026-12-28). The admins see the five
 * registers; the Operations Head, who reads as an Admin with `view_only`, sees the four on orders.
 * Profit & Loss has its own route behind requireSuperAdmin.
 */
const TITLE = { orders: "Order Register", unbilled: "Unbilled Work", receivables: "Receivables", closed: "Closed Register", attendance: "Attendance Register", profit: "Profit and Loss" } as const;
type Name = keyof typeof TITLE;

const filtersOf = (q: Request["query"]): RegisterFilters => {
  const csm = Number(q.csm);
  const client = typeof q.client === "string" ? q.client.trim() : "";
  return { csm: Number.isInteger(csm) && csm > 0 ? csm : undefined, client: client || undefined };
};

async function build(name: Name, req: Request, forExcel: boolean): Promise<Register & { period: string }> {
  const f = filtersOf(req.query);
  if (name === "attendance") {
    const month = isMonth(req.query.month) ? req.query.month : todayIst().slice(0, 7);
    if (month > todayIst().slice(0, 7)) throw new RangeError400("Pick this month or an earlier one.");
    return { ...(await attendanceRegister(month)), period: month };
  }
  if (name === "unbilled") return { ...(await unbilledWork(f)), period: todayIst() };
  if (name === "receivables") return { ...(await receivables(f)), period: todayIst() };
  const range = parseRange(fyRangeQuery(req.query, req.fy));
  const made = await (name === "orders" ? orderRegister(range, f, forExcel) : name === "closed" ? closedRegister(range, f) : profitAndLoss(range, f));
  return { ...made, period: `${range.from} to ${range.to}` };
}

const isOpenTo = (req: Request, name: Name) => req.user!.role === "ADMIN" && !(name === "attendance" && req.user!.view_only);

const send = (pick: (req: Request) => string, excel: boolean) => async (req: Request, res: Response) => {
  try {
    const name = pick(req);
    if (!Object.prototype.hasOwnProperty.call(TITLE, name)) return res.status(404).json({ message: "No such report." });
    if (!isOpenTo(req, name as Name)) return res.status(403).json({ message: "You don't have access to this report." });
    const made = await build(name as Name, req, excel);
    if (!excel) return res.json({ period: made.period, ...made.data });
    res.setHeader("Content-Disposition", `attachment; filename="${TITLE[name as Name]} ${made.period}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    return res.send(await workbook(req.user!.branch_id === null ? await withBranchSheets(made.sheets) : made.sheets));
  } catch (err) {
    if (err instanceof RangeError400) return res.status(400).json({ message: err.message });
    console.error("Register error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Profit is never reached through the open route: it has no name there. */
const openName = (req: Request) => (req.params.name === "profit" ? "" : String(req.params.name));
export const getRegister = send(openName, false);
export const exportRegister = send(openName, true);
export const getProfit = send(() => "profit", false);
export const exportProfit = send(() => "profit", true);

const one = (load: (id: number, req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "ADMIN") return res.status(403).json({ message: "You don't have access to this report." });
    const id = Number(req.params.id);
    const found = Number.isInteger(id) && id > 0 ? await load(id, req) : null;
    return found ? res.json(found) : res.status(404).json({ message: "No such order." });
  } catch (err) {
    console.error("Register order error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
export const getRegisterOrder = one((id) => orderLines(id));
export const getProfitOrder = one((id) => orderProfit(id));
/** The production cost and the profit in it go to the Super Admin only. */
export const getOrderExpenses = one((id, req) => orderExpenses(id, req.user!.is_super_admin && !req.user!.view_only));
