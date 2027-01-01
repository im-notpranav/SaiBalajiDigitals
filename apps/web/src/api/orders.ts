import type { CashPerson } from "@/lib/cash-customer";
import type { RowProblem } from "@/components/uploads/FixThis";
import { apiFetch, apiDownload, apiClient } from "./client";
import type { Transport } from "@/lib/transport-ask";
import type { CreateOrderInput, Invoice, Order, OrderStore } from "@sb-oms/shared-types";

export interface BulkItem {
  media: string;
  width_inches: number;
  height_inches: number;
  qty: number;
  rate: number;
  total_sft: number;
  amount: number;
  /** A line remark from the sheet's Remark column (D20). */
  remarks?: string;
  remarks_other_text?: string | null;
}
export interface BulkStore {
  store_name: string;
  location: string;
  items: BulkItem[];
}
/** One client's rows of an uploaded sheet, not saved yet. */
export interface BulkOrder {
  client_name: string;
  date: string;
  has_other_dates: boolean;
  first_row: number;
  expected_order_no: string | null;
  /** The client's CSM and backup from Master Library; null: open to every CSM. */
  client_csm?: { id: number; name: string } | null;
  client_backup_csm?: { id: number; name: string } | null;
  client_csms?: { branch_id: number; csm: { id: number; name: string } | null; backup: { id: number; name: string } | null }[];
  /** For a CSM: why this client is not theirs to order for, or null. */
  owner_problem?: string | null;
  /** The sheet's transportation, for an order with a store Out of Base City. */
  transport?: { km: number; rate: number } | null;
  stores: BulkStore[];
}
export interface BulkPreview {
  orders: BulkOrder[];
  errors: RowProblem[];
  error_count: number;
  /** Rows with at least one problem. */
  wrong_rows: number;
  /** Clients with a wrong row: not among `orders` until it is right (2026-12-25). */
  blocked_clients: string[];
  /** A wrong row names no client, so every order waits. */
  blocks_all: boolean;
  header_row: number;
  /** Where each column is, counted from 0. */
  cols: Record<string, number>;
}

export async function downloadOrderTemplate() {
  return apiDownload("/orders/template");
}

export async function previewBulkOrders(file: File): Promise<BulkPreview> {
  const res = await apiClient.post<BulkPreview>("/orders/bulk/preview?partial=1", file, {
    headers: { "Content-Type": "application/octet-stream" },
  });
  return res.data;
}

export async function createBulkOrders(orders: (BulkOrder & { csm_user_id?: number })[]) {
  return apiFetch<{ orders: { id: number; order_no: string; client_name: string }[] }>("/orders/bulk", {
    method: "POST",
    data: {
      orders: orders.map((o) => ({
        client_name: o.client_name,
        date: o.date,
        csm_user_id: o.csm_user_id,
        ...(o.transport && { transport: o.transport }),
        stores: o.stores.map((s) => ({
          store_name: s.store_name,
          location: s.location,
          items: s.items.map(({ media, width_inches, height_inches, qty, rate, remarks, remarks_other_text }) => ({
            media, width_inches, height_inches, qty, rate,
            ...(remarks ? { remarks, remarks_other_text: remarks_other_text ?? null } : {}),
          })),
        })),
      })),
    },
  });
}

export interface OrdersQuery {
  order_no?: string;
  client?: string;
  store?: string;
  status?: string;
  section?: "active" | "completed" | "all";
  q?: string;
  /** "1": allotted and not filled — no stores and no items yet. */
  waiting?: "1";
  page?: number;
  limit?: number;
  /** Whole item rows. Lists otherwise carry only what the order tables show. */
  items?: "full";
}

export async function fetchOrders(params: OrdersQuery = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== "") qs.set(k, String(v));
  }
  const q = qs.toString();
  const res = await apiFetch<any>(`/orders${q ? `?${q}` : ""}`);
  return {
    orders: res.data || [],
    pagination: { page: res.page, limit: params.limit || 50, total: res.total }
  };
}

/**
 * How many open orders are allotted and still waiting for their CSM: no stores, no items. A CSM
 * gets only their own. Cache it under ["orders", ...] so anything that changes orders refreshes it.
 */
export async function fetchWaitingOrderCount(): Promise<number> {
  const res = await fetchOrders({ waiting: "1", section: "active", limit: 1 });
  return Number(res.pagination.total) || 0;
}

export async function fetchOrder(id: number) {
  const res = await apiFetch<Order>(`/orders/${id}`);
  return { order: res };
}

export async function createOrder(data: CreateOrderInput) {
  const res = await apiFetch<Order>("/orders", {
    method: "POST",
    data,
  });
  return { order: res };
}

export async function updateOrder(id: number, data: CreateOrderInput) {
  const res = await apiFetch<Order>(`/orders/${id}`, {
    method: "PUT",
    data,
  });
  return { order: res };
}

export async function deleteOrder(id: number) {
  return apiFetch<{ ok: boolean }>(`/orders/${id}`, { method: "DELETE" });
}

/* ─── Order header and stores ─────────────────────────────────────
   Separate from updateOrder on purpose: header fields stay editable later in the
   pipeline than line items, and are not restricted to the order's creator. */

export interface OrderDetailsPatch {
  client_name?: string;
  cash_customer?: CashPerson;
  /** null clears the PO; omit the key to leave it alone. */
  po_number?: string | null;
  remarks?: string | null;
  remarks_other_text?: string | null;
  order_remark?: string | null;
}

export async function updateOrderDetails(id: number, data: OrderDetailsPatch) {
  const res = await apiFetch<Order>(`/orders/${id}/details`, { method: "PATCH", data });
  return { order: res };
}

export interface StorePatch {
  store_name?: string;
  location?: string;
  /** null clears the PO; omit the key to leave it alone. */
  po_number?: string | null;
  transport?: Transport | null;
}

export async function updateStore(orderId: number, storeId: number, data: StorePatch) {
  return apiFetch<OrderStore>(`/orders/${orderId}/stores/${storeId}`, { method: "PATCH", data });
}

/** The POs of saved lines, for a client that takes one per line. Null clears one. */
export async function updateLinePos(orderId: number, items: { id: number; po_number: string | null }[]) {
  return apiFetch<{ updated: number }>(`/orders/${orderId}/items/po`, { method: "PATCH", data: { items } });
}

/** The saved lines whose PO the form changed. A line sent without one keeps its own. */
export function changedLinePos(order: Order, payload: CreateOrderInput) {
  const saved = new Map((order.items ?? []).map((i) => [i.id, i.po_number || null]));
  return payload.stores
    .flatMap((s) => s.items)
    .filter((i) => i.id && saved.has(i.id) && i.po_number !== undefined && (i.po_number || null) !== saved.get(i.id))
    .map((i) => ({ id: i.id!, po_number: i.po_number || null }));
}

/** Allot Order: an admin opens an order for a CSM. Leave the number out to take the next in the series. */
export async function startOrder(data: { client_name: string; cash_customer?: CashPerson; csm_user_id: number; order_no?: string | null }) {
  return apiFetch<Order>("/orders/start", { method: "POST", data });
}

/**
 * The next number in the series and this financial year's code, as the server sees them.
 * `next` is null once the year's numbers are used up (past ORD{YY}9999).
 */
export async function fetchNextOrderNumber() {
  const res = await apiClient.get<{ next_order_number: string | null; seq: { year_code: string } }>("/admin/order-sequence");
  return { next: res.data.next_order_number, yearCode: res.data.seq.year_code };
}

export async function addStore(orderId: number, data: { store_name: string; location: string; po_number?: string | null; no_printing?: boolean; transport?: Transport | null }) {
  return apiFetch<OrderStore>(`/orders/${orderId}/stores`, { method: "POST", data });
}

export async function deleteStore(orderId: number, storeId: number) {
  return apiFetch<{ message: string }>(`/orders/${orderId}/stores/${storeId}`, { method: "DELETE" });
}

export async function markStoreInstalled(orderId: number, storeId: number) {
  const res = await apiFetch<Order>(`/orders/${orderId}/stores/${storeId}/install`, { method: "PUT", data: {} });
  return { order: res };
}

/** Several stores of one order installed together; the ones not ready come back in `skipped`. */
export const markStoresInstalled = (orderId: number, store_ids: number[]) =>
  apiFetch<{ installed: number; skipped: { store_id: number; store_name: string; reason: string }[] }>(`/orders/${orderId}/stores/install`, { method: "PUT", data: { store_ids } });

/** Takes back an automatic installation (D18) while the order has no bill. */
/** One line installed (2026-12-20); the store goes in with its last line. */
export const markLineInstalled = (orderId: number, itemId: number) =>
  apiFetch<{ store_installed: boolean; status: string }>(`/orders/${orderId}/items/${itemId}/install`, { method: "PUT", data: {} });

/** The CSM sends an installation back with a reason: one line, or the whole store. */
export const rejectInstall = (orderId: number, storeId: number, reason: string, itemId?: number) =>
  apiFetch<{ ok: true }>(`/orders/${orderId}/stores/${storeId}/reject-install`, { method: "POST", data: { reason, item_id: itemId } });

export const undoAutoInstall = (orderId: number, storeId: number) =>
  apiFetch<{ status: string }>(`/orders/${orderId}/stores/${storeId}/undo-auto-install`, { method: "POST", data: {} });

/** Mark a store direct install (no printing) or take the mark off: its CSM, the Production Manager or an admin. */
export const setStorePrinting = (orderId: number, storeId: number, noPrinting: boolean) =>
  apiFetch<OrderStore>(`/orders/${orderId}/stores/${storeId}/printing`, { method: "PUT", data: { no_printing: noPrinting } });

/* ─── Invoices ─────────────────────────────────────────────────────
   An order can carry several invoices, each covering its own set of stores. */

export async function createInvoice(
  orderId: number,
  data: { invoice_no: string; bill_amount: number; tax_amount: number; billing_date: string; store_ids: number[] }
) {
  return apiFetch<Invoice & { covered_total: number }>(`/orders/${orderId}/invoices`, { method: "POST", data });
}

export async function recordInvoicePayment(
  orderId: number,
  invoiceId: number,
  amount_received: number,
  payment_date: string
) {
  return apiFetch<Invoice>(`/orders/${orderId}/invoices/${invoiceId}/payment`, {
    method: "PUT",
    data: { amount_received, payment_date },
  });
}

export async function editInvoiceBilling(
  orderId: number,
  invoiceId: number,
  data: { invoice_no?: string; bill_amount?: number; tax_amount?: number; billing_date?: string; store_ids?: number[] }
) {
  return apiFetch<Invoice>(`/orders/${orderId}/invoices/${invoiceId}/billing`, { method: "PATCH", data });
}

export async function editInvoicePayment(
  orderId: number,
  invoiceId: number,
  data: { amount_received?: number; payment_date?: string }
) {
  return apiFetch<Invoice>(`/orders/${orderId}/invoices/${invoiceId}/payment-edit`, { method: "PATCH", data });
}

export async function getFollowUps(id: number) {
  return apiFetch<any[]>(`/orders/${id}/follow-ups`);
}

export async function createFollowUp(id: number, note: string) {
  return apiFetch<any>(`/orders/${id}/follow-ups`, {
    method: "POST",
    data: { note },
  });
}

export async function closeOrder(id: number, payload: { remarks?: string | null, remarks_other_text?: string | null }) {
  const res = await apiFetch<Order>(`/orders/${id}/close`, {
    method: "PUT",
    data: payload,
  });
  return { order: res };
}

export async function forceCloseOrder(id: number, payload: { remarks: string, remarks_other_text?: string | null, confirm_order_no: string }) {
  const res = await apiFetch<Order>(`/orders/${id}/force-close`, {
    method: "PUT",
    data: payload,
  });
  return { order: res };
}

/** Which of these locations are Out of Base City, and what the transportation line is called. */
export const fetchFarLocations = (locations: string[]) =>
  apiFetch<{ locations: string[]; transport: string }>("/orders/out-of-base-city", { method: "POST", data: { locations } });

/** Takes the transportation line off an order with no store Out of Base City. */
export const removeTransport = (id: number) => apiFetch<unknown>(`/orders/${id}/transport`, { method: "DELETE" });

/** Admin only, at once. An order's CSM asks for it with a change request. */
export const cancelOrder = (id: number, reason: string) =>
  apiFetch<{ status: string }>(`/orders/${id}/cancel`, { method: "POST", data: { reason } });

/** Admin only: a closed order that is not fully paid goes back to where it stands. */
export const reopenOrder = (id: number, reason: string) =>
  apiFetch<{ status: string }>(`/orders/${id}/reopen`, { method: "POST", data: { reason } });

export async function flagOrderItem(orderId: number, itemId: number, is_flagged: boolean, flag_reason?: string | null) {
  const res = await apiFetch<any>(`/orders/${orderId}/items/${itemId}/flag`, {
    method: "PATCH",
    data: { is_flagged, flag_reason },
  });
  return res;
}

export interface ItemRemarkPayload {
  remarks: string | null;
  remarks_other_text?: string | null;
  /** With Reprint: printed before its approval, first in every queue. */
  urgent?: boolean;
  /** Extra / Less Amount figure. */
  adjustment_amount?: number | null;
  /** Sent to the CSM when their proposal is rejected or changed. */
  decision_note?: string | null;
  /** Refused when someone else has decided the request since it was shown. */
  only_waiting?: boolean;
}

/** Admin: set and confirm a line remark, or clear it (which rejects a CSM's proposal). */
export async function setItemLossRemark(orderId: number, itemId: number, payload: ItemRemarkPayload) {
  return apiFetch<any>(`/orders/${orderId}/items/${itemId}/remark`, { method: "PUT", data: payload });
}

/** A whole-order Extra / Less Amount on one store: a request from a CSM, approved at once from an admin. */
export async function createOrderAdjustment(
  orderId: number,
  data: { order_store_id: number; type: "ExtraAmount" | "LessAmount"; amount: number; reason: string },
) {
  return apiFetch<any>(`/orders/${orderId}/adjustments`, { method: "POST", data });
}

/** Admin: approve (optionally at another figure) or reject a whole-order adjustment. */
export async function decideOrderAdjustment(
  orderId: number,
  adjustmentId: number,
  data: { action: "approve" | "reject"; amount?: number; note?: string | null; only_waiting?: boolean },
) {
  return apiFetch<any>(`/orders/${orderId}/adjustments/${adjustmentId}`, { method: "PATCH", data });
}

/** Line items of one order given to one or more machines; `release` also takes back a line an operator has. */
export const setItemsMachines = (orderId: number, item_ids: number[], machine_ids: number[], release = false) =>
  apiFetch<{ updated: number; held: number; finished: number }>(`/orders/${orderId}/items/machine`, {
    method: "PATCH",
    data: { item_ids, machine_ids, release },
  });

/** The one place on the office network that holds the order's design files; null clears it. */
export const setDesignPath = (orderId: number, path: string | null) =>
  apiFetch<{ order: { id: number; design_path: string | null; design_set_at: string | null } }>(`/orders/${orderId}/design`, {
    method: "PUT",
    data: { path },
  });

/** `machine_id` says which machine an operator finished, on a line that is on several. */
export async function completeOrderItem(orderId: number, itemId: number, production_completed: boolean, machine_id?: number) {
  return apiFetch<any>(`/orders/${orderId}/items/${itemId}/complete`, {
    method: "PATCH",
    data: { production_completed, machine_id },
  });
}

export interface CompleteProductionResult {
  orders: number;
  items: number;
  skipped_flagged: number;
  skipped_orders: number;
  skipped_unassigned: number;
}

/**
 * Production Manager: mark orders produced. Each entry is a whole order, or only the items
 * listed for it. Unassigned items count too; flagged ones are skipped.
 */
export async function completeProduction(orders: { order_id: number; item_ids?: number[] }[], confirmation_reason: string, unassigned_worker_id?: number) {
  return apiFetch<CompleteProductionResult>("/orders/production/complete", {
    method: "POST",
    data: { orders, confirmation_reason, unassigned_worker_id },
  });
}

/** Production team: send back an item that was given to them by mistake. */
export async function returnOrderItem(orderId: number, itemId: number, reason: string) {
  return apiFetch<{ success: true }>(`/orders/${orderId}/items/${itemId}/return`, {
    method: "POST",
    data: { reason },
  });
}

export interface InvoiceReminderResult {
  reminded: number;
  skipped_recent: number;
  skipped_no_csm: number;
  not_found: number;
  csms: number;
  /** How many of those CSMs have an email address and were emailed too. */
  emailed: number;
}

/** Accounts: remind each order's CSM to send its invoice details (in-app and email). */
export async function remindInvoiceDetails(orderIds: number[]) {
  return apiFetch<InvoiceReminderResult>("/orders/invoice-reminders", {
    method: "POST",
    data: { order_ids: orderIds },
  });
}

export async function exportOrders(params: OrdersQuery = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== "") qs.set(k, String(v));
  }
  const q = qs.toString();
  return apiDownload(`/orders/export${q ? `?${q}` : ""}`);
}

export interface EmailExportPayload {
  to: string;
  subject?: string;
  message?: string;
  section?: string;
  status?: string;
  q?: string;
}

export async function emailExport(payload: EmailExportPayload) {
  return apiFetch<{ message: string; orders_count: number; items_count: number }>(
    "/orders/export/email",
    { method: "POST", data: payload }
  );
}

export async function getRecentRecipients(q?: string) {
  const qs = q ? `?q=${encodeURIComponent(q)}` : "";
  return apiFetch<string[]>(`/reports/email-recipients${qs}`);
}

/** The order's shared notes thread, oldest first. */
export async function fetchOrderNotes(orderId: number) {
  return apiFetch<{ notes: import("@sb-oms/shared-types").OrderNote[] }>(`/orders/${orderId}/notes`);
}

export async function addOrderNote(orderId: number, body: string) {
  return apiFetch<{ note: import("@sb-oms/shared-types").OrderNote }>(`/orders/${orderId}/notes`, {
    method: "POST",
    data: { body },
  });
}
