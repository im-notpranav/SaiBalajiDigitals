import { apiDownload, apiFetch } from "./client";
import type { BillTags, BillingFigures, CashContact } from "./billing";

/**
 * Accounts (owner, 2026-12-22): payments recorded on the order, apart from its bills, and bills
 * asked of the CSM.
 */

export const PAYMENT_METHODS = ["Bank transfer", "UPI", "Cash", "Cheque", "Other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PayFilter = "all" | "unasked" | "none" | "part" | "paid" | "advance";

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
  /** Set for a cash customer, whose orders are listed from the day they are made. */
  cash_contact: CashContact | null;
  /** A cash customer's or a No Bill client's order. */
  not_billed: boolean;
  lines_installed: number;
  line_count: number;
  /** Installed work with no bill: asked for by the CSM, or not yet. Null when nothing can be billed. */
  bill_state: "requested" | "not_requested" | null;
  can_remind: boolean;
  reminded_at: string | null;
  bill_tags?: BillTags | null;
}

export const fetchPaymentOrders = (q: string, state: PayFilter) =>
  apiFetch<{ orders: PaymentOrderRow[]; more: number; counts: Record<PayFilter, number> }>("/billing/payment-orders", { params: { q: q || undefined, state } });

export interface OrderPaymentPicture {
  order: { id: number; order_no: string; client_name: string; csm_name: string; status: string; date: string; cash_contact: CashContact | null; not_billed: boolean };
  stores: { id: number; s_no: number; store_name: string; location: string; installed_at: string | null; invoice_id: number | null }[];
  figures: BillingFigures & { advance: number; installed_value: number };
  bills: { id: number; invoice_no: string; bill_amount: number; tax_amount: number; total: number; billing_date: string | null; is_cash: boolean; no_bill: boolean; received: number; due: number }[];
  payments: { id: number; amount: number; paid_on: string; method: string | null; reference: string | null; note: string | null; recorded_by: string | null; created_at: string }[];
  follow_ups: { id: number; note: string; created_at: string; author: { id: number; name: string } | null }[];
  /** Where a payment's receipt is emailed; null when the client gets none. */
  receipt_to: string | null;
  /** Only in the answer to a payment just recorded. */
  receipt_sent?: string | null;
}

export const fetchOrderPayments = (id: number) => apiFetch<OrderPaymentPicture>(`/orders/${id}/payments`);

export const recordOrderPayment = (
  id: number,
  data: { amount: number; paid_on: string; method: PaymentMethod | null; reference: string; note: string; seen_paid: number; receipt: boolean },
) => apiFetch<OrderPaymentPicture>(`/orders/${id}/payments`, { method: "POST", data });

export const moveOrderPayment = (id: number, data: { from_invoice_id: number; to_invoice_id: number; amount: number }) =>
  apiFetch<OrderPaymentPicture>(`/orders/${id}/payments/move`, { method: "POST", data });

/* ------------------------------------------------------------- bill requests */

export type BillRequestStatus = "REQUESTED" | "SUBMITTED" | "RETURNED" | "CONFIRMED" | "CANCELLED";
export type BillRequestView = "open" | "done";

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
  decided_at: string | null;
  return_reason: string | null;
  invoice_no: string | null;
  bill_amount: number | null;
  tax_amount: number | null;
  billing_date: string | null;
  store_ids: number[];
  file_name: string | null;
  file_size: number | null;
  papers: BillPaper[];
  invoice: { id: number; invoice_no: string } | null;
  lines_installed: number;
  line_count: number;
  days_waiting: number;
  order_value: number;
  can_bill_now: number;
  bill_tags?: BillTags | null;
  stores: { id: number; s_no: number; store_name: string; location: string; installed_at: string | null; invoice_id: number | null }[];
}

export const fetchBillRequests = (view: BillRequestView) =>
  apiFetch<{ requests: BillRequest[]; counts: Record<BillRequestView, number> }>("/billing/requests", { params: { view } });

/** The CSM asks Accounts for the bill of what is installed on an order. */
export const requestBill = (order_id: number, note: string | null) => apiFetch<{ id: number }>("/billing/requests", { method: "POST", data: { order_id, note } });

export interface RemindResult {
  reminded: number;
  csms: number;
  skipped_recent: number;
  already_requested: number;
  no_csm: string[];
}
/** One reminder per CSM. Without `order_ids`, about every order whose bill is not asked for. */
export const remindCsms = (order_ids?: number[]) => apiFetch<RemindResult>("/billing/remind", { method: "POST", data: order_ids ? { order_ids } : {} });

export const uploadBillFile = (id: number, file: File) =>
  apiFetch<{ file_name: string }>(`/billing/requests/${id}/file`, {
    method: "POST",
    params: { name: file.name },
    data: file,
    headers: { "Content-Type": file.type || "application/octet-stream" },
  });

/** Accounts makes the bill the CSM asked for. Its file goes up first. */
export const makeBill = (id: number, data: { invoice_no: string; bill_amount: number; tax_amount: number; billing_date: string; store_ids: number[]; promo_name?: string | null }) =>
  apiFetch(`/billing/requests/${id}/bill`, { method: "POST", data });

/** Accounts sends a request back with a reason; the CSM takes theirs back without one. */
export const cancelBillRequest = (id: number, reason?: string) => apiFetch(`/billing/requests/${id}/cancel`, { method: "POST", data: { reason } });

/** The bill, opened in a new tab. The tab is opened first, so a pop-up blocker lets it through. */
export const openBillFile = (id: number) => openInTab(`/billing/requests/${id}/file`);

async function openInTab(url: string) {
  const tab = window.open("", "_blank");
  try {
    const file = URL.createObjectURL(await apiFetch<Blob>(url, { responseType: "blob" }));
    if (tab) tab.location.href = file;
    setTimeout(() => URL.revokeObjectURL(file), 60_000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}

/* ------------------------------------------------------------- papers on a bill request (owner, 2026-12-29) */

export type PaperKind = "PO" | "WORK_DETAILS" | "ANNEXURE" | "OTHER";
export const PAPER_KINDS: { key: PaperKind; label: string }[] = [
  { key: "PO", label: "PO" },
  { key: "WORK_DETAILS", label: "Work Details" },
  { key: "ANNEXURE", label: "Annexure" },
  { key: "OTHER", label: "Others" },
];
export const PAPER_MAX = 10 * 1024 * 1024;
export const PAPERS_PER_BOX = 10;
export const PAPER_ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,image/jpeg,image/png,image/webp,image/heic,application/pdf";

export interface BillPaper {
  id: number;
  kind: PaperKind;
  file_name: string;
  mime: string;
  size_bytes: number;
  created_at: string;
}
export interface OrderPaperGroup {
  /** The bill request the papers came with. */
  id: number;
  created_at: string;
  invoice_no: string | null;
  open: boolean;
  can_edit: boolean;
  papers: BillPaper[];
}

export const fetchOrderPapers = (orderId: number) => apiFetch<{ requests: OrderPaperGroup[] }>(`/billing/orders/${orderId}/papers`).then((r) => r.requests);
export const addPaper = (requestId: number, kind: PaperKind, file: File) =>
  apiFetch<BillPaper>(`/billing/requests/${requestId}/papers`, {
    method: "POST",
    params: { kind, name: file.name },
    data: file,
    headers: { "Content-Type": "application/octet-stream" },
  });
export const removePaper = (requestId: number, id: number) => apiFetch(`/billing/requests/${requestId}/papers/${id}`, { method: "DELETE" });

export const opensInTab = (mime: string) => mime.startsWith("image/") || mime === "application/pdf";
/** Photos and PDF open in a new tab; Word, Excel and PowerPoint files are downloaded. */
export const openFile = (url: string, mime: string) => (opensInTab(mime) ? openInTab(url) : apiDownload(url));
export const openPaper = (requestId: number, p: BillPaper) => openFile(`/billing/requests/${requestId}/papers/${p.id}`, p.mime);
