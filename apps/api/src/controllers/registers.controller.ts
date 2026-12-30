import type { Request, Response } from "express";
import { bookFile } from "../services/books-xlsx";
import { buildBook, isBook, type Book } from "../services/books";
import { orderExpenses, orderProfit, profitAndLoss } from "../services/profit";
import { attendanceRegister, closedRegister, isMonth, noteOf, orderLines, orderRegister, receivables, unbilledWork, type Register, type RegisterFilters } from "../services/registers";
import { workbook } from "../services/styled-xlsx";
import { addMonths } from "../services/csm-targets";
import { withBranchBook, withBranchSheets } from "../utils/branch-tags";
import { fyRangeQuery } from "../utils/fy";
import { parseRange, RangeError400, todayIst, type ReportRange } from "../utils/report-range";

/**
 * GET /api/reports/register/:name and its /export (owner, 2026-12-28). The admins see every
 * register; the Operations Head, who reads as an Admin with `view_only`, sees all but attendance.
 * Seven of them are the owner's own Excel formats (2026-12-30, books.ts): ?view=simple or detailed
 * gives the page that view, and the Excel file always has both.
 * Profit & Loss has its own route behind requireSuperAdmin.
 */
const TITLE = { orders: "Order Register", unbilled: "Pending Orders", receivables: "Outstanding", closed: "Closed Orders", loss: "Loss Orders", expenses: "Expenses", printing: "Printing", targets: "CSM Targets", review: "CSM Monthly Review", attendance: "Attendance Register", profit: "Profit and Loss" } as const;
type Name = keyof typeof TITLE;

const filtersOf = (q: Request["query"]): RegisterFilters => {
  const csm = Number(q.csm);
  const client = typeof q.client === "string" ? q.client.trim() : "";
  return { csm: Number.isInteger(csm) && csm > 0 ? csm : undefined, client: client || undefined };
};

type Made = Register & { period: string; range: ReportRange | null; month?: string; book?: Book };
/** The two reports a CSM opens too, for their own figures only (owner, 2026-12-30). */
const OWN: readonly string[] = ["targets", "review"];
const scopeOf = (name: string, req: Request): RegisterFilters => (OWN.includes(name) ? { csm: req.user!.role === "CSM" ? req.user!.id : filtersOf(req.query).csm } : filtersOf(req.query));
async function build(name: Name, req: Request, forExcel: boolean): Promise<Made> {
  const made = await register(name, req, forExcel);
  if (!isBook(name) || !(forExcel || req.query.view || OWN.includes(name))) return made;
  const f = scopeOf(name, req);
  // What the free work cost to make is the Super Admin's alone, on the page and in the file.
  // The banks are the whole company's, so a Branch Head does not get them.
  const sees = { cost: seesCost(req), banks: req.user!.branch_id === null };
  const book = await buildBook(name, made, made.range, f, { id: req.user!.id, role: req.user!.role }, sees, made.month);
  return { ...made, book };
}
const seesCost = (req: Request) => !!req.user!.is_super_admin && !req.user!.view_only;

/** The register itself. Loss, Expenses and Printing are only in the owner's formats, so theirs is empty. */
async function register(name: Name, req: Request, forExcel: boolean): Promise<Made> {
  const f = filtersOf(req.query);
  if (name === "review") {
    // The meeting is about the month that is over.
    const month = isMonth(req.query.month) ? req.query.month : addMonths(todayIst().slice(0, 7), -1);
    if (month > todayIst().slice(0, 7)) throw new RangeError400("Pick this month or an earlier one.");
    return { data: {}, sheets: [], period: month, range: null, month };
  }
  if (name === "attendance") {
    const month = isMonth(req.query.month) ? req.query.month : todayIst().slice(0, 7);
    if (month > todayIst().slice(0, 7)) throw new RangeError400("Pick this month or an earlier one.");
    return { ...(await attendanceRegister(month)), period: month, range: null };
  }
  if (name === "unbilled") return { ...(await unbilledWork(f)), period: todayIst(), range: null };
  if (name === "receivables") return { ...(await receivables(f)), period: todayIst(), range: null };
  const range = parseRange(fyRangeQuery(req.query, req.fy));
  const period = `${range.from} to ${range.to}`;
  if (name === "loss" || name === "expenses" || name === "printing" || name === "targets") return { data: {}, sheets: [], period, range };
  const made = await (name === "orders" ? orderRegister(range, f, forExcel) : name === "closed" ? closedRegister(range, f) : profitAndLoss(range, f));
  return { ...made, period, range };
}

/** Sheets of the earlier files that say what the owner's formats do not: where each order stands and how it closed. */
const KEPT: Partial<Record<string, Record<string, string>>> = {
  orders: { Orders: "Order Status", "By month": "By Month" },
  unbilled: { "Unbilled orders": "Where The Work Is" },
  receivables: { "Bills to collect": "Due Dates" },
  closed: { "Closed orders": "Payments And Write Offs", "By month": "By Month" },
};

const isOpenTo = (req: Request, name: Name) => (OWN.includes(name) && req.user!.role === "CSM") || req.user!.role === "ADMIN" && !(name === "attendance" && req.user!.view_only);

const send = (pick: (req: Request) => string, excel: boolean) => async (req: Request, res: Response) => {
  try {
    const name = pick(req);
    if (!Object.prototype.hasOwnProperty.call(TITLE, name)) return res.status(404).json({ message: "No such report." });
    if (!isOpenTo(req, name as Name)) return res.status(403).json({ message: "You don't have access to this report." });
    const made = await build(name as Name, req, excel);
    if (name === "loss") res.setHeader("Cache-Control", "no-store");
    if (!excel) {
      if (!made.book) return res.json({ period: made.period, ...made.data });
      const { figures, groups, extra } = made.book;
      return res.json({ period: made.period, view: req.query.view === "detailed" ? made.book.detailed : made.book.simple, figures, groups, ...extra });
    }
    res.setHeader("Content-Disposition", `attachment; filename="${TITLE[name as Name]} ${made.period}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    // Head office's files say which branch each order is of.
    const headOffice = req.user!.branch_id === null;
    const sheets = headOffice ? await withBranchSheets(made.sheets, name === "orders") : made.sheets;
    if (!made.book || !isBook(name)) return res.send(await workbook(sheets));
    const book = headOffice ? await withBranchBook(made.book, name === "orders") : made.book;
    const note = `${made.month ? `Month: ${made.month.split("-").reverse().join("-")}    ` : ""}${await noteOf(scopeOf(name, req), made.range ?? undefined)}`;
    const kept = KEPT[name] ?? {};
    return res.send(await bookFile(name, book, note, sheets.flatMap((sheet) => (kept[sheet.name] ? [{ name: kept[sheet.name]!, sheet }] : []))));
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
