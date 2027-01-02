import { apiDownload, apiFetch } from "./client";
import type { DayStatus } from "./attendance";
import type { ReportMail } from "./reports";

/** The registers under Reports (owner, 2026-12-28). Profit & Loss and the costs answer the Super Admin only. */
export type RegisterName = "orders" | "unbilled" | "receivables" | "closed" | "loss" | "expenses" | "printing" | "targets" | "review" | "attendance" | "profit" | "taxinvoices" | "papers";

export interface RegisterQuery {
  from?: string;
  to?: string;
  csm?: number;
  client?: string;
  /** The Order Register alone: every order of one client or cash customer, by its key in the list below. */
  who?: string;
  /** YYYY-MM, for the Attendance Register and the CSM Monthly Review. */
  month?: string;
  /** The owner's own formats (2026-12-30): one row an order, or every line and column. */
  view?: "simple" | "detailed";
  /** CSM Targets alone: what its page is narrowed by. */
  q?: string;
  branch?: number;
  basis?: string;
  reached?: "yes" | "no";
  decision?: string;
}

const qs = (q: RegisterQuery) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v != null && v !== "") p.set(k, String(v));
  return p.size ? `?${p}` : "";
};
const base = (name: RegisterName) => (name === "profit" ? "/reports/profit" : `/reports/register/${name}`);

/** A client or cash customer with how many orders they made. */
/** How many orders and their value without tax. Closed is all less open; a cancelled order's value counts nowhere. */
export interface OrderCounts {
  orders: number;
  open: number;
  /** Among the closed ones. */
  cancelled: number;
  amount: number;
  open_amount: number;
}
export interface ClientOrdersRow extends OrderCounts {
  key: string;
  name: string;
  code: string | null;
  is_cash: boolean;
  phone: string | null;
  area: string | null;
  last: string | null;
  /** The shared cash client: every cash customer in the list is counted in it too. */
  all_cash: boolean;
}
export const fetchClientOrders = () => apiFetch<{ clients: ClientOrdersRow[] }>("/reports/client-orders");
export const fetchOneClientOrders = (who: string) => apiFetch<{ counts: OrderCounts; cancelled_ids: number[] }>("/reports/client-orders/one", { params: { who } });

export const fetchRegister = <T>(name: RegisterName, q: RegisterQuery) => apiFetch<T>(`${base(name)}${qs(q)}`);
export const emailRegister = (name: RegisterName, q: RegisterQuery, mail: ReportMail) => apiFetch<{ message: string }>(`${base(name)}/email${qs(q)}`, { method: "POST", data: mail });
export const downloadRegister = (name: RegisterName, q: RegisterQuery) => apiDownload(`${base(name)}/export${qs(q)}`);

/** What every order row carries. */
export interface OrderRow {
  order_id: number;
  order_no: string;
  order_date: string;
  client: string;
  client_short: string;
  csm: string;
  po_number: string;
  stores: string;
  store_count: number;
  media: string;
  lines: number;
  sft: number;
  cases: string[];
  value: number;
  billed: number;
  tax: number;
  received: number;
  to_collect: number;
  left_to_bill: number;
}
export type Stage = "Not started" | "In production" | "To be installed" | "To be billed" | "Part billed or paid" | "Waiting for payment" | "Closed";
interface Grouped {
  name: string;
  orders: number;
  amount: number;
}
type Period = { period: string };

export interface OrderRegister extends Period {
  totals: { orders: number; value: number; open: number; open_value: number; closed: number; billed: number; received: number; free: number };
  stages: { stage: Stage; orders: number; value: number }[];
  cases: { name: string; orders: number }[];
  by_month: { label: string; orders: number; value: number }[];
  by_csm: Grouped[];
  rows: (OrderRow & { stage: Stage; status: string; stage_days: number | null; closed_on: string | null })[];
}

export interface UnbilledWork extends Period {
  totals: { orders: number; left: number; ready: number; ready_orders: number; rest: number; part_billed: number; oldest: number };
  stages: { stage: string; orders: number; amount: number }[];
  by_age: { label: string; orders: number; amount: number }[];
  by_csm: Grouped[];
  by_client: (Grouped & { short: string })[];
  rows: (OrderRow & { stages: string[]; next: string; ready: number; rest: number; days: number; bucket: string })[];
}

export interface Receivables extends Period {
  totals: { bills: number; orders: number; billed: number; received: number; to_receive: number; overdue: number; overdue_bills: number; soon: number; soon_bills: number };
  by_age: { label: string; invoices: number; to_receive: number }[];
  by_client: { name: string; short: string; bills: number; amount: number; overdue: number }[];
  by_csm: { name: string; bills: number; amount: number }[];
  rows: {
    order_id: number;
    order_no: string;
    client: string;
    contact: string;
    csm: string;
    stores: string;
    invoice_no: string;
    invoice_date: string;
    due_on: string;
    bill_amount: number;
    tax_amount: number;
    invoice_amount: number;
    advance_received: number;
    to_receive: number;
    days: number;
    bucket: string;
    credit_days: number;
    overdue_days: number;
    last_paid: string | null;
    state: "Overdue" | "Due in 7 days" | "Not due yet";
  }[];
}

export type CloseKind = "Paid in full" | "Closed by admin" | "Nothing to bill" | "Merged" | "Cancelled";
export interface ClosedRegister extends Period {
  totals: { orders: number; value: number; received: number; written_off: number; written_off_orders: number; avg_days: number | null; free: number };
  by_how: { how: CloseKind; orders: number; value: number; share: number | null }[];
  by_month: { label: string; orders: number; value: number }[];
  speed: { label: string; orders: number }[];
  cases: { name: string; orders: number }[];
  rows: (OrderRow & { closed_on: string; how: CloseKind; merged_into: string | null; note: string; written_off: number; days: number })[];
}

export interface AttendanceRegister extends Period {
  month: string;
  totals: { people: number; rate: number | null; days: number; half: number; absent: number; leave: number; minutes: number; overtime_minutes: number };
  daily: { day: string; off: string | null; present: number; half: number; absent: number; leave: number; overtime: number }[];
  rows: {
    key: string;
    name: string;
    emp_code: string | null;
    role: string;
    lates: number;
    full_days: number;
    half_days: number;
    days: number;
    absent: number;
    leave: number;
    minutes: number;
    overtime_minutes: number;
    rate: number | null;
    marks: { day: string; status: DayStatus | null; off: string | null; minutes: number; overtime: number }[];
  }[];
}

export type ProfitRow = OrderRow & {
  income: number;
  write_off: number;
  production: number;
  payments: number;
  /** Purchase bills on the order, material given less what came back, petty cash spent (owner, 2027-01-02). */
  purchases: number;
  material: number;
  petty: number;
  expected: number;
  expenses: number;
  /** Null while the cost of a line item is not known. */
  profit: number | null;
  margin: number | null;
  missing: string[];
  closed_on?: string;
};
export interface ProfitTotals {
  orders: number;
  income: number;
  write_off: number;
  production: number;
  payments: number;
  purchases: number;
  material: number;
  petty: number;
  expected: number;
  expenses: number;
  order_profit: number;
  profit_orders: number;
  profit_sum: number;
  loss_orders: number;
  loss_sum: number;
  left_out: number;
  left_out_value: number;
}
export interface ProfitGroup {
  name: string;
  orders: number;
  income: number;
  expenses: number;
  profit: number;
}
export interface ProfitAndLoss extends Period {
  totals: ProfitTotals & { company: number; all_expenses: number; net: number };
  /** False while filtered by CSM or client: the company's own costs are then left out. */
  whole: boolean;
  company: { kind: string; amount: number }[];
  company_rows: { kind: string; on: string; what: string; detail: string; amount: number }[];
  by_month: { label: string; orders: number; income: number; expenses: number; net: number }[];
  /** With the costs of each branch, and head office's own apart. Empty while one branch is open or picked. */
  by_branch: ProfitGroup[];
  by_client: ProfitGroup[];
  by_csm: ProfitGroup[];
  by_media: { media: string; lines: number; sft: number; qty: number; income: number; cost: number; profit: number }[];
  free: { kind: string; lines: number; cost: number }[];
  missing: { media: string; orders: number }[];
  rows: ProfitRow[];
  running: { totals: ProfitTotals; rows: ProfitRow[] };
}

export interface OrderLines {
  lines: { id: number; store: string; location: string; media: string; width: number; height: number; qty: number; sft: number; per_piece: boolean; rate: number; amount: number; kind: string; state: string }[];
  bills: { id: number; no: string; date: string | null; amount: number; tax: number; received: number }[];
}
export type BookValue = string | number | null;
export type BookRow = Record<string, BookValue>;
export interface BookCol {
  key: string;
  head: string;
  /** A "pct" comes as Excel keeps it: 0.5 is 50%. */
  kind: "text" | "day" | "num" | "money" | "age" | "pct";
  sum?: boolean;
}
/** A report in the owner's Excel format. The Excel file is made from the same rows. */
export interface Book {
  period: string;
  view: { cols: BookCol[]; rows: BookRow[]; stack: { keys: string[]; w: number }[]; bands: number[]; empty: string };
  figures: { label: string; value: number; kind: "money" | "num" | "age" | "pct"; note?: string }[];
  groups: { title: string; head: string; key: string | null; sums: string[]; /** Columns that no view has, and what `lines` counts there. */ cols?: BookCol[]; each?: string; rows: { name: string; lines: number; sums: number[] }[] }[];
  /** Outstanding only. */
  clients?: { name: string; short: string; person: string; phone: string; email: string }[];
  /** Pending 2nd Invoice & GRN and the CSM Monthly Review: the heading of the owner's sheet. */
  heading?: string;
  /** Pending 2nd Invoice & GRN only: every bill behind its figures. */
  bills?: Book["view"];
  /** CSM Monthly Review only: what the meeting goes through, and what to print for it. */
  points?: string[];
  printouts?: string[];
  /** Expenses only. */
  banks?: { sno: number; name: string; account: string; bank: string; as_of: string | null; balance: number | null }[];
}
/** The Super Admin's tick on a paid request. */
export const setPaymentAudit = (id: number, ok: boolean) => apiFetch(`/payment-requests/${id}/audit`, { method: "PUT", data: { ok } });

export const fetchOrderLines = (id: number) => apiFetch<OrderLines>(`/reports/register/order/${id}`);

export interface OrderProfit {
  row: ProfitRow;
  lines: { id: number; media: string; qty: number; sft: number; income: number; kind: string; /** `standard_used`: no production cost is typed, so the minimum rate stands in. */ cost: { rate: number; per_piece: boolean; cost: number; standard_used?: boolean; /** The line costs this percent of its amount, not its rate. */ share?: number; /** Its item was given from stock and costs as material. */ from_stock?: boolean } | null; own: boolean; usual: { rate: number; per_piece: boolean; standard_used?: boolean } | null }[];
  payments: { id: number; to: string; what: string; purpose: string; amount: number; paid: boolean; on: string }[];
  others: OtherCost[];
}
/** A purchase bill, material given or petty cash on an order. */
export interface OtherCost {
  key: string;
  what: string;
  detail: string;
  amount: number;
  on: string;
  /** Of a purchase bill: the bill, and for the Admin the payment it may be counted twice with. */
  bill_id?: number;
  twice?: { kind: "petty" | "request"; who: string; on: string; amount: number };
}
/** The expenses box on an order. `cost` and `profit` come to the Super Admin only. */
export interface OrderExpenses {
  division: { kind: string; billed: boolean; lines: number; qty: number; sft: number; worth: number; cost?: number | null }[];
  by_expense: { what: string; amount: number }[];
  paid: number;
  expected: number;
  others: (OtherCost & { label: string })[];
  /** Stock items given to it that have no cost yet. */
  unpriced: string[];
  /** Everything spent: payments and the others. */
  total: number;
  profit?: OrderProfit;
}
export const fetchOrderExpenses = (id: number) => apiFetch<OrderExpenses>(`/reports/order-expenses/${id}`);
export const fetchOrderProfit = (id: number) => apiFetch<OrderProfit>(`/reports/profit/order/${id}`);

// ---------------------------------------------------------------------------------------
// Production costs and monthly costs

const COSTS = "/production-costs";
interface CostRate {
  id: number;
  rate: number;
  per_piece: boolean;
  from: string;
  note: string | null;
}
export interface CostItem {
  id: number;
  name: string;
  is_active: boolean;
  per_piece: boolean;
  rate_varies: boolean;
  /** Paid through payment requests, so it needs no cost. */
  is_transport?: boolean;
  /** The minimum rate that stands in while no cost is typed. */
  instead?: number | null;
  /** How many order lines use it. */
  lines: number;
  now: CostRate | null;
  history: CostRate[];
}
export const fetchCosts = () => apiFetch<{ items: CostItem[] }>(COSTS);
export const setCost = (mediaId: number, data: { rate: number; from: string; note?: string | null }) => apiFetch(`${COSTS}/${mediaId}`, { method: "PUT", data });
/** One line of one order, in place of the usual cost. */
export const setLineCost = (itemId: number, data: { rate: number; per_piece: boolean }) => apiFetch(`${COSTS}/lines/${itemId}`, { method: "PUT", data });
export const removeLineCost = (itemId: number) => apiFetch(`${COSTS}/lines/${itemId}`, { method: "DELETE" });
export const removeCost = (id: number) => apiFetch(`${COSTS}/rates/${id}`, { method: "DELETE" });
export const downloadCostSheet = () => apiDownload(`${COSTS}/template`);

export interface TypedCost {
  row: number;
  media: string;
  rate: string;
  from: string;
}
export interface CostCheck {
  good: { row: number; media: string; per_piece: boolean; rate: number; from: string }[];
  wrong: (TypedCost & { problem: string })[];
}
export const previewCostSheet = (file: File) => apiFetch<CostCheck>(`${COSTS}/preview`, { method: "POST", data: file, headers: { "Content-Type": "application/octet-stream" } });
export const checkCostRows = (rows: TypedCost[]) => apiFetch<CostCheck>(`${COSTS}/rows`, { method: "POST", data: { rows, save: false } });
export const saveCostRows = (rows: TypedCost[]) => apiFetch<{ saved: number }>(`${COSTS}/rows`, { method: "POST", data: { rows, save: true } });

export interface Overhead {
  id: number;
  label: string;
  amount: number;
  note: string | null;
  /** Null: a cost of head office. */
  branch_id: number | null;
  branch: string | null;
}
export interface OverheadMonth {
  month: string;
  total: number;
  rows: Overhead[];
  /** Salaries already paid through payment requests that month. */
  salary_paid: number;
}
export const fetchOverheads = () => apiFetch<{ months: OverheadMonth[] }>(`${COSTS}/overheads`);
export const saveOverhead = (id: number | null, data: { month: string; label: string; amount: number; note: string | null; branch_id?: number | null }) => apiFetch(`${COSTS}/overheads${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", data });
export const removeOverhead = (id: number) => apiFetch(`${COSTS}/overheads/${id}`, { method: "DELETE" });
export const copyOverheads = (month: string) => apiFetch<{ copied: number }>(`${COSTS}/overheads/copy`, { method: "POST", data: { month } });
