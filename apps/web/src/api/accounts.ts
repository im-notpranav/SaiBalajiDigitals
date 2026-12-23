import { apiFetch } from "./client";
import type { BillingFigures } from "./billing";

/**
 * Accounts (owner, 2026-12-22): payments recorded on the order, apart from its bills, and bills
 * asked of the CSM.
 */

export const PAYMENT_METHODS = ["Bank transfer", "UPI", "Cash", "Cheque", "Other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PayFilter = "all" | "none" | "part" | "paid" | "advance";

export interface PaymentOrderRow {
  id: number;
  order_no: string;
  client_name: string;
  csm_name: string;
  status: string;
  date: string;
  store_count: number;
  stores_installed: number;
  value: number;
  billed: number;
  paid: number;
  advance: number;
  balance: number;
  state: "none" | "part" | "paid";
  last_paid_on: string | null;
}

export const fetchPaymentOrders = (q: string, state: PayFilter) =>
  apiFetch<{ orders: PaymentOrderRow[]; more: number; counts: Record<PayFilter, number> }>("/billing/payment-orders", { params: { q: q || undefined, state } });

export interface OrderPaymentPicture {
  order: { id: number; order_no: string; client_name: string; csm_name: string; status: string; date: string };
  stores: { id: number; s_no: number; store_name: string; location: string; installed_at: string | null; invoice_id: number | null }[];
  figures: BillingFigures & { advance: number; installed_value: number };
  bills: { id: number; invoice_no: string; bill_amount: number; billing_date: string | null; is_cash: boolean; received: number; due: number }[];
  payments: { id: number; amount: number; paid_on: string; method: string | null; reference: string | null; note: string | null; recorded_by: string | null; created_at: string }[];
  follow_ups: { id: number; note: string; created_at: string; author: { id: number; name: string } | null }[];
}

export const fetchOrderPayments = (id: number) => apiFetch<OrderPaymentPicture>(`/orders/${id}/payments`);

export const recordOrderPayment = (
  id: number,
  data: { amount: number; paid_on: string; method: PaymentMethod | null; reference: string; note: string; seen_paid: number },
) => apiFetch<OrderPaymentPicture>(`/orders/${id}/payments`, { method: "POST", data });

export const moveOrderPayment = (id: number, data: { from_invoice_id: number; to_invoice_id: number; amount: number }) =>
  apiFetch<OrderPaymentPicture>(`/orders/${id}/payments/move`, { method: "POST", data });

export const correctOrderPayment = (id: number, data: { amount: number; reason: string }) =>
  apiFetch<OrderPaymentPicture>(`/orders/${id}/payments/correct`, { method: "POST", data });

/* ------------------------------------------------------------- bill requests */

export type BillRequestStatus = "REQUESTED" | "SUBMITTED" | "RETURNED" | "CONFIRMED" | "CANCELLED";
export type BillRequestView = "open" | "submitted" | "done";

export interface BillRequest {
  id: number;
  status: BillRequestStatus;
  order_id: number;
  order_no: string;
  client_name: string;
  csm_id: number | null;
  csm_name: string;
  asked_by: string | null;
  asked_note: string | null;
  created_at: string;
  submitted_at: string | null;
  decided_at: string | null;
  return_reason: string | null;
  invoice_no: string | null;
  bill_amount: number | null;
  billing_date: string | null;
  store_ids: number[];
  file_name: string | null;
  file_size: number | null;
  invoice: { id: number; invoice_no: string } | null;
  reminded_at: string | null;
  remind_count: number;
  /** When the CSM says the bill will come (yyyy-mm-dd), and why not now. */
  expected_on: string | null;
  delay_reason: string | null;
  promise_missed: boolean;
  days_waiting: number;
  order_value: number;
  can_bill_now: number;
  stores: { id: number; s_no: number; store_name: string; location: string; installed_at: string | null; invoice_id: number | null }[];
}

export const fetchBillRequests = (view: BillRequestView) =>
  apiFetch<{ requests: BillRequest[]; counts: Record<BillRequestView, number> }>("/billing/requests", { params: { view } });

export interface AskResult {
  asked: number;
  reminded: number;
  skipped_recent: number;
  already_sent: number;
  no_csm: string[];
  nothing_to_bill: string[];
}
export const askForBills = (order_ids: number[]) => apiFetch<AskResult>("/billing/requests", { method: "POST", data: { order_ids } });

export interface RemindResult {
  reminded: number;
  csms: number;
  skipped_recent: number;
  promised: number;
  no_csm: string[];
}
/** One reminder per CSM. Without `ids`, every CSM who owes a bill. */
export const remindCsms = (ids?: number[]) => apiFetch<RemindResult>("/billing/requests/remind", { method: "POST", data: ids ? { ids } : {} });

export const promiseBill = (id: number, data: { expected_on: string; reason: string }) =>
  apiFetch<{ ok: true }>(`/billing/requests/${id}/promise`, { method: "POST", data });

export const uploadBillFile = (id: number, file: File) =>
  apiFetch<{ file_name: string }>(`/billing/requests/${id}/file`, {
    method: "POST",
    params: { name: file.name },
    data: file,
    headers: { "Content-Type": file.type || "application/octet-stream" },
  });

export const submitBill = (id: number, data: { invoice_no: string; bill_amount: number; billing_date: string; store_ids: number[] }) =>
  apiFetch<{ ok: true }>(`/billing/requests/${id}/submit`, { method: "POST", data });

export const confirmBill = (id: number) => apiFetch(`/billing/requests/${id}/confirm`, { method: "POST" });
export const returnBill = (id: number, reason: string) => apiFetch(`/billing/requests/${id}/return`, { method: "POST", data: { reason } });
export const cancelBillRequest = (id: number) => apiFetch(`/billing/requests/${id}/cancel`, { method: "POST" });

/** The bill, opened in a new tab. The tab is opened first, so a pop-up blocker lets it through. */
export async function openBillFile(id: number) {
  const tab = window.open("", "_blank");
  try {
    const blob = await apiFetch<Blob>(`/billing/requests/${id}/file`, { responseType: "blob" });
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}
