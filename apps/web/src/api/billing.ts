import { apiFetch } from "./client";

/**
 * Accounts after the bills (role review phase 3, 2026-12-11): close-short requests (D14 b),
 * the admin's order value (D14 c) and bills overdue past the client's credit days (D15).
 */

/** What an order is worth and where its bills stand, as GET /orders/:id returns it. */
export interface BillingFigures {
  value: number;
  /** Before tax, like the value. */
  billed: number;
  /** Tax on the bills, received on top of the value. */
  tax: number;
  received: number;
  left_to_bill: number;
  outstanding: number;
  short: number;
  fully_billed: boolean;
  /** Billed above the value: a bill needs editing down. */
  over_billed: number;
}

/** The two tags on an order's bills (owner, 2027-01-02). Null when it has neither. */
export interface BillTags {
  /** Still to bill on an order billed in part, before tax; 0 for none. */
  balance: number;
  /** The bills whose signed second copy is not back. */
  copies: string[];
}

export type CloseRequestStatus = "Requested" | "Approved" | "Rejected";

export interface CloseRequest {
  id: number;
  order_id: number;
  reason: string;
  short_amount: number;
  status: CloseRequestStatus;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
  requested_by: number | null;
  requester: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  order?: { id: number; order_no: string; client_name: string; creator_name: string; status: string };
}

export async function requestCloseShort(orderId: number, reason: string) {
  return apiFetch<{ request: CloseRequest }>(`/orders/${orderId}/close-requests`, { method: "POST", data: { reason } });
}

export async function listCloseRequests(status: CloseRequestStatus = "Requested") {
  const res = await apiFetch<{ requests: CloseRequest[] }>(`/billing/close-requests?status=${status}`);
  return res.requests;
}

export async function approveCloseRequest(id: number, note?: string) {
  return apiFetch<{ request: CloseRequest }>(`/billing/close-requests/${id}/approve`, { method: "POST", data: { note: note || null } });
}

export async function rejectCloseRequest(id: number, note: string) {
  return apiFetch<{ request: CloseRequest }>(`/billing/close-requests/${id}/reject`, { method: "POST", data: { note } });
}

export async function setOrderValue(orderId: number, value: number, reason: string) {
  return apiFetch<{ status: string; billing: BillingFigures }>(`/orders/${orderId}/value`, { method: "POST", data: { value, reason } });
}

export interface OverdueBill {
  invoice_id: number;
  invoice_no: string;
  order_id: number;
  order_no: string;
  client_name: string;
  csm_name: string;
  billing_date: string;
  due_date: string;
  credit_days: number;
  bill_amount: number;
  amount_received: number;
  outstanding: number;
  days_overdue: number;
  bill_tags?: BillTags | null;
}

export interface OverdueReport {
  count: number;
  outstanding: number;
  clients: { client_name: string; bills: number; outstanding: number; oldest_days: number }[];
  bills: OverdueBill[];
}

export async function fetchOverdueBills() {
  return apiFetch<OverdueReport>("/billing/overdue");
}


// ---------------------------------------------------------------------------
// Accountant: Pending Invoicing and Receivables (change list 2026-12-20 H, renamed 2026-12-22)
// ---------------------------------------------------------------------------

/** An order with installed work not yet on a bill. */
export interface ToBillRow {
  cash_review: boolean;
  advance_limit: number;
  id: number;
  order_no: string;
  csm_id: number | null;
  csm_name: string;
  client_name: string;
  status: string;
  store_count: number;
  stores_installed: number;
  order_value: number;
  installed_value: number;
  billed: number;
  /** Installed work not yet on a bill: the most the next bill may be. */
  can_bill_now: number;
  bill_tags?: BillTags | null;
  days_waiting: number;
  waiting_since: string;
  lines_installed: number;
  line_count: number;
  csm_active: boolean;
  /** The open bill request, once the CSM has asked. */
  request_id: number | null;
  requested_at: string | null;
  /** When Accounts last reminded the CSM about this order. */
  reminded_at: string | null;
  /** When the client asked for this bill from their portal. */
  client_asked_at: string | null;
}

export async function fetchToBill() {
  return apiFetch<{ orders: ToBillRow[]; total: number }>("/billing/to-bill");
}

/** A cash customer's phone and area (owner, 2026-12-28). */
export interface CashContact {
  /** Who the order is for, when its client is the shared "Cash Customer". */
  name: string | null;
  phone: string | null;
  area: string | null;
}

export type BillState = "unpaid" | "part_paid" | "paid" | "closed";
export type BillView = "collect" | "overdue" | "paid" | "all";

export interface BillRow {
  /** The tags of the whole order, so they may be about another bill of it. */
  bill_tags?: BillTags | null;
  /** Null for a cash customer's order whose bill comes at the installation. */
  invoice_id: number | null;
  invoice_no: string | null;
  is_cash: boolean;
  /** A No Bill client's order: entered by the system, never sent for billing. */
  no_bill: boolean;
  cash_contact: CashContact | null;
  /** A rate on the order is not approved yet, so the amount may change. */
  rate_waiting: boolean;
  order_date: string;
  order_id: number;
  order_no: string;
  client_name: string;
  csm_id: number | null;
  csm_name: string;
  bill_amount: number;
  amount_received: number;
  outstanding: number;
  billing_date: string | null;
  due_date: string | null;
  days_overdue: number;
  paid_at: string | null;
  state: BillState;
  /** The signed second copy and the client's GRN, as YYYY-MM-DD. */
  second_copy_on: string | null;
  grn_needed: boolean;
  grn_no: string | null;
  grn_received_on: string | null;
}

export interface BillsReport {
  view: BillView;
  counts: Record<BillView, number>;
  outstanding: number;
  bills: BillRow[];
  more: number;
}

export async function fetchBills(view: BillView) {
  return apiFetch<BillsReport>(`/billing/bills?view=${view}`);
}
