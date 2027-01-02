import type { Request, Response } from "express";
import { bookFile } from "../services/books-xlsx";
import { emailFailed, emailReport, reportRecipient } from "../services/email/report-mail";
import { buildBook, isBook, type Book } from "../services/books";
import { orderExpenses, orderProfit, profitAndLoss } from "../services/profit";
import { seesStockCost } from "../services/inventory";
import { attendanceMonth } from "../utils/attendance-month";
import { attendanceRegister, closedRegister, isMonth, noteOf, orderLines, orderRegister, orderWhere, receivables, unbilledWork, type Register, type RegisterFilters } from "../services/registers";
import { workbook } from "../services/styled-xlsx";
import { addMonths, targetFilterNote, targetFilterOf } from "../services/csm-targets";
import { withBranchBook, withBranchSheets } from "../utils/branch-tags";
import { fyRangeQuery } from "../utils/fy";
import { istDay, parseRange, rangeOf, RangeError400, todayIst, type ReportRange } from "../utils/report-range";
import { prisma } from "../utils/prisma";
import { whoIs } from "./client-orders.controller";

/**
 * GET /api/reports/register/:name and its /export (owner, 2026-12-28). The admins see every
 * register; the Operations Head, who reads as an Admin with `view_only`, sees all but attendance, and a Branch Manager all of the branch.
 * Seven of them are the owner's own Excel formats (2026-12-30, books.ts): ?view=simple or detailed
 * gives the page that view, and the Excel file always has both.
 * Profit & Loss has its own route behind requireSuperAdmin.
 */
const TITLE = { orders: "Order Register", unbilled: "Pending Orders", receivables: "Outstanding", closed: "Closed Orders", loss: "Loss Orders", expenses: "Expenses", printing: "Printing", targets: "CSM Targets", review: "CSM Monthly Review", taxinvoices: "Tax Invoice", papers: "Pending 2nd Invoice & GRN", attendance: "Attendance Register", profit: "Profit and Loss" } as const;
type Name = keyof typeof TITLE;

const filtersOf = (q: Request["query"]): RegisterFilters => {
  const csm = Number(q.csm);
  const client = typeof q.client === "string" ? q.client.trim() : "";
  return { csm: Number.isInteger(csm) && csm > 0 ? csm : undefined, client: client || undefined };
};

/** `?who=` on the Order Register: all the orders one client or cash customer ever made (owner, 2026-12-31). */
async function clientsOrders(who: string, forExcel: boolean): Promise<Made> {
  const of = await whoIs(who);
  if (!of) throw new RangeError400("This client is no longer in the list. Go back and pick them again.");
  const f: RegisterFilters = { client: of.client, phone: of.phone, label: of.label };
  const span = await prisma.order.aggregate({ where: orderWhere(f), _min: { date: true }, _max: { date: true } });
  const today = todayIst();
  const last = span._max.date ? istDay(span._max.date) : today;
  const range = rangeOf(span._min.date ? istDay(span._min.date) : today, last > today ? last : today);
  return { ...(await orderRegister(range, f, forExcel)), period: of.label, range, filters: f };
}
const whoIn = (name: string, req: Request) => (name === "orders" && typeof req.query.who === "string" ? req.query.who.slice(0, 200) : "");

type Made = Register & { /** Set where the filters are not those of the address. */ filters?: RegisterFilters; period: string; range: ReportRange | null; month?: string; book?: Book };
/** The two reports a CSM opens too, for their own figures only (owner, 2026-12-30). */
const OWN: readonly string[] = ["targets", "review"];
/** The two reports about bills: the Accountant's too, and a CSM's for their own orders (owner, 2027-01-02). */
const BILLS: readonly string[] = ["taxinvoices", "papers"];
const scopeOf = (name: string, req: Request): RegisterFilters => {
  if (BILLS.includes(name)) return { ...filtersOf(req.query), ...(req.user!.role === "CSM" ? { csm: req.user!.id } : {}) };
  if (!OWN.includes(name)) return filtersOf(req.query);
  if (req.user!.role === "CSM") return { csm: req.user!.id };
  return { csm: filtersOf(req.query).csm, ...(name === "targets" ? { target: targetFilterOf(req.query) } : {}) };
};
async function build(name: Name, req: Request, forExcel: boolean): Promise<Made> {
  const made = await register(name, req, forExcel);
  if (!isBook(name) || !(forExcel || req.query.view || OWN.includes(name) || BILLS.includes(name))) return made;
  const f = scopeOf(name, req);
  // What the free work cost to make is the Super Admin's alone, on the page and in the file.
  // The banks are the whole company's, so a Branch Manager does not get them.
  const sees = { cost: seesCost(req), banks: req.user!.branch_id === null };
  const book = await buildBook(name, made, made.range, f, { id: req.user!.id, role: req.user!.role }, sees, made.month);
  return { ...made, book };
}
const seesCost = (req: Request) => !!req.user!.is_super_admin && !req.user!.view_only;

/** The register itself. Loss, Expenses and Printing are only in the owner's formats, so theirs is empty. */
async function register(name: Name, req: Request, forExcel: boolean): Promise<Made> {
  const f = filtersOf(req.query);
  const who = whoIn(name, req);
  if (who) return clientsOrders(who, forExcel);
  if (name === "review") {
    // The meeting is about the month that is over.
    const month = isMonth(req.query.month) ? req.query.month : addMonths(todayIst().slice(0, 7), -1);
    if (month > todayIst().slice(0, 7)) throw new RangeError400("Pick this month or an earlier one.");
    return { data: {}, sheets: [], period: month, range: null, month };
  }
  if (name === "attendance") {
    const now = attendanceMonth(todayIst());
    const month = isMonth(req.query.month) ? req.query.month : now;
    if (month > now) throw new RangeError400("Pick this month or an earlier one.");
    return { ...(await attendanceRegister(month)), period: month, range: null };
  }
  if (name === "unbilled") return { ...(await unbilledWork(f)), period: todayIst(), range: null };
  if (name === "receivables") return { ...(await receivables(f)), period: todayIst(), range: null };
  if (name === "papers") return { data: {}, sheets: [], period: todayIst(), range: null };
  const range = parseRange(fyRangeQuery(req.query, req.fy));
  const period = `${range.from} to ${range.to}`;
  if (name === "loss" || name === "expenses" || name === "printing" || name === "targets" || name === "taxinvoices") return { data: {}, sheets: [], period, range };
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

const isOpenTo = (req: Request, name: Name) =>
  (OWN.includes(name) && req.user!.role === "CSM") || (BILLS.includes(name) && ["CSM", "ACCOUNTS"].includes(req.user!.role)) || req.user!.role === "ADMIN" && !(name === "attendance" && req.user!.overseer === "OPERATIONS_HEAD");

/** The Excel file of a register. */
async function fileOf(name: Name, made: Made, req: Request): Promise<{ data: Buffer; filename: string }> {
  // A client's name goes into the file name without what a file name or a header cannot hold.
  const filename = `${TITLE[name]} ${made.period.replace(/[^\w .()&-]+/g, " ").trim()}.xlsx`;
  // Head office's files say which branch each order is of.
  const headOffice = req.user!.branch_id === null;
  const sheets = headOffice ? await withBranchSheets(made.sheets, name === "orders") : made.sheets;
  if (!made.book || !isBook(name)) return { data: await workbook(sheets), filename };
  const book = headOffice ? await withBranchBook(made.book, name === "orders") : made.book;
  const { target } = scopeOf(name, req);
  const note = `${made.month ? `Month: ${made.month.split("-").reverse().join("-")}    ` : ""}${await noteOf(made.filters ?? scopeOf(name, req), made.range ?? undefined)}${target ? `    ${await targetFilterNote(target)}` : ""}`;
  const kept = KEPT[name] ?? {};
  return { data: await bookFile(name, book, note, sheets.flatMap((sheet) => (kept[sheet.name] ? [{ name: kept[sheet.name]!, sheet }] : []))), filename };
}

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
    const { data, filename } = await fileOf(name as Name, made, req);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    return res.send(data);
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
/** POST /api/reports/register/:name/email: the same file, by email. Profit & Loss is never emailed. */
export const emailRegister = async (req: Request, res: Response) => {
  try {
    const name = openName(req);
    if (!Object.prototype.hasOwnProperty.call(TITLE, name)) return res.status(404).json({ message: "No such report." });
    if (!isOpenTo(req, name as Name)) return res.status(403).json({ message: "You don't have access to this report." });
    const to = reportRecipient(req, res);
    if (!to) return;
    const made = await build(name as Name, req, true);
    await emailReport(req, to, await fileOf(name as Name, made, req), TITLE[name as Name], made.period);
    return res.json({ message: `Report emailed to ${to}.` });
  } catch (err) {
    if (err instanceof RangeError400) return res.status(400).json({ message: err.message });
    return emailFailed(res, err);
  }
};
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
export const getOrderExpenses = one((id, req) => orderExpenses(id, req.user!.is_super_admin && !req.user!.view_only, seesStockCost(req.user!)));
