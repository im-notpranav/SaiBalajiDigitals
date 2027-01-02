import type { ReportTab } from "@/api/reports";

// The report routes read their address through this file. A route's search parser ships in the
// app's first download, so it must not import the reports page, which brings the charts with it.

/** The registers of the Reports menu, and the Super Admin's cost page (2026-12-28). */
export type RegisterTab = "orders" | "unbilled" | "receivables" | "closed" | "loss" | "expenses" | "printing" | "targets" | "review" | "attendance" | "profit" | "costs" | "taxinvoices" | "papers";
const REGISTERS: Record<RegisterTab, true> = { orders: true, unbilled: true, receivables: true, closed: true, loss: true, expenses: true, printing: true, targets: true, review: true, attendance: true, profit: true, costs: true, taxinvoices: true, papers: true };

/** How a register is shown: the owner's simple and detailed views, and the dashboards around them (2026-12-30). */
export type RegisterView = "simple" | "detailed" | "report" | "dashboard" | "clients" | "overdue" | "customer" | "totals" | "overview";
const VIEWS: Record<RegisterView, true> = { simple: true, detailed: true, report: true, dashboard: true, clients: true, overdue: true, customer: true, totals: true, overview: true };

export interface ReportsSearch {
  report?: RegisterTab;
  view?: RegisterView;
  /** YYYY-MM, for the Attendance Register and the CSM Monthly Review. */
  month?: string;
  tab?: ReportTab;
  from?: string;
  to?: string;
  csm?: number;
  client?: string;
  operator?: number;
}

/** Typed as a full record so that a new tab cannot be left out. */
const TABS: Record<ReportTab, true> = {
  orders: true,
  money: true,
  csm: true,
  production: true,
  allocation: true,
  payments: true,
  masters: true,
  system: true,
  printing: true,
  turnover: true,
  delay: true,
  loss: true,
  wastage: true,
  pending: true,
  outstanding: true,
};

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the page's URL search, so a report can be bookmarked or sent as a link. */
export function parseReportsSearch(s: Record<string, unknown>): ReportsSearch {
  const day = (v: unknown) => (typeof v === "string" && DAY_RE.test(v) ? v : undefined);
  const csm = Number(s.csm);
  return {
    report: typeof s.report === "string" && s.report in REGISTERS ? (s.report as RegisterTab) : undefined,
    view: typeof s.view === "string" && s.view in VIEWS ? (s.view as RegisterView) : undefined,
    month: typeof s.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s.month) ? s.month : undefined,
    tab: typeof s.tab === "string" && s.tab in TABS ? (s.tab as ReportTab) : undefined,
    from: day(s.from),
    to: day(s.to),
    csm: Number.isInteger(csm) && csm > 0 ? csm : undefined,
    client: typeof s.client === "string" && s.client.trim() ? s.client : undefined,
    operator: Number.isInteger(Number(s.operator)) && Number(s.operator) > 0 ? Number(s.operator) : undefined,
  };
}
