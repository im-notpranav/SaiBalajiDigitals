import { apiFetch, apiDownload, apiClient } from "./client";
import type { CreateOrderInput, Invoice, Order, OrderStore, ProductionOrder } from "@sb-oms/shared-types";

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
  /** For a CSM: why this client is not theirs to order for, or null. */
  owner_problem?: string | null;
  stores: BulkStore[];
}
export interface BulkPreview {
  orders: BulkOrder[];
  errors: { row: number; message: string }[];
  error_count: number;
}

export async function downloadOrderTemplate() {
  return apiDownload("/orders/template");
}

export async function previewBulkOrders(file: File): Promise<BulkPreview> {
  const res = await apiClient.post<BulkPreview>("/orders/bulk/preview", file, {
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

export async function fetchProductionOrders() {
  const res = await fetchOrders({ status: "Active", limit: 50 });
  return { orders: res.orders as unknown as ProductionOrder[] };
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
}

export async function updateStore(orderId: number, storeId: number, data: StorePatch) {
  return apiFetch<OrderStore>(`/orders/${orderId}/stores/${storeId}`, { method: "PATCH", data });
}

/** Allot Order: an admin opens an order for a CSM. Leave the number out to take the next in the series. */
export async function startOrder(data: { client_name: string; csm_user_id: number; order_no?: string | null }) {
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

export async function addStore(orderId: number, data: { store_name: string; location: string; po_number?: string | null; no_printing?: boolean }) {
  return apiFetch<OrderStore>(`/orders/${orderId}/stores`, { method: "POST", data });
}

export async function deleteStore(orderId: number, storeId: number) {
  return apiFetch<{ message: string }>(`/orders/${orderId}/stores/${storeId}`, { method: "DELETE" });
}

export async function markStoreInstalled(orderId: number, storeId: number) {
  const res = await apiFetch<Order>(`/orders/${orderId}/stores/${storeId}/install`, { method: "PUT", data: {} });
  return { order: res };
}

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
  data: { invoice_no: string; bill_amount: number; billing_date: string; store_ids: number[] }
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
  data: { invoice_no?: string; bill_amount?: number; billing_date?: string; store_ids?: number[] }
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

export async function submitInvoice(id: number, invoice_no: string, bill_amount: number, billing_date: string) {
  const res = await apiFetch<Order>(`/orders/${id}/invoice`, {
    method: "PUT",
    data: { invoice_no, bill_amount, billing_date },
  });
  return { order: res };
}

export async function editBilling(id: number, data: { invoice_no?: string; bill_amount?: number; billing_date?: string }) {
  const res = await apiFetch<Order>(`/orders/${id}/billing`, {
    method: "PATCH",
    data,
  });
  return { order: res };
}

export async function editPaymentDetails(id: number, data: { amount_received?: number; payment_date?: string }) {
  const res = await apiFetch<Order>(`/orders/${id}/payment-edit`, {
    method: "PATCH",
    data,
  });
  return { order: res };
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

export async function forceCloseOrder(id: number, payload: { remarks: string, remarks_other_text?: string | null }) {
  const res = await apiFetch<Order>(`/orders/${id}/force-close`, {
    method: "PUT",
    data: payload,
  });
  return { order: res };
}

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
  /** Extra / Less Amount figure. */
  adjustment_amount?: number | null;
  /** Sent to the CSM when their proposal is rejected or changed. */
  decision_note?: string | null;
}

/** Admin: set and confirm a line remark, or clear it (which rejects a CSM's proposal). */
export async function setItemLossRemark(orderId: number, itemId: number, payload: ItemRemarkPayload) {
  return apiFetch<any>(`/orders/${orderId}/items/${itemId}/remark`, { method: "PUT", data: payload });
}

/** CSM: ask an admin for an Extra / Less Amount on a saved line. */
export async function requestItemAdjustment(
  orderId: number,
  itemId: number,
  data: { type: "ExtraAmount" | "LessAmount"; amount: number; reason: string },
) {
  return apiFetch<any>(`/orders/${orderId}/items/${itemId}/adjustment-request`, { method: "POST", data });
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
  data: { action: "approve" | "reject"; amount?: number; note?: string | null },
) {
  return apiFetch<any>(`/orders/${orderId}/adjustments/${adjustmentId}`, { method: "PATCH", data });
}
export async function assignOrderItem(orderId: number, itemId: number, assigned_to: number[]) {
  return apiFetch<any>(`/orders/${orderId}/items/${itemId}/assign`, {
    method: "PATCH",
    data: { assigned_to },
  });
}

export type BulkAssignMode = "add" | "replace";

/** Many items of one order in one save. Finished items are skipped, not reopened. */
export async function bulkAssignOrderItems(
  orderId: number,
  mode: BulkAssignMode,
  assignments: { item_id: number; user_ids: number[] }[],
) {
  return apiFetch<{ updated: number; skipped: number }>(`/orders/${orderId}/items/assign`, {
    method: "PATCH",
    data: { mode, assignments },
  });
}

export interface AssignSuggestion {
  item_id: number;
  user_ids: number[];
  /** How many past items of this media had exactly these teams. */
  based_on: number;
}

/** Teams each unassigned item's media was most often given before. */
export async function fetchAssignSuggestions(orderId: number) {
  return apiFetch<{ suggestions: AssignSuggestion[] }>(`/orders/${orderId}/assign-suggestions`);
}

export async function markOrderInstalled(id: number) {
  const res = await apiFetch<Order>(`/orders/${id}/install`, { method: "PUT", data: {} });
  return { order: res };
}

export async function recordPayment(id: number, amount_received: number, payment_date: string) {
  const res = await apiFetch<Order>(`/orders/${id}/payment`, {
    method: "PUT",
    data: { amount_received, payment_date },
  });
  return { order: res };
}

export async function completeOrderItem(orderId: number, itemId: number, production_completed: boolean) {
  return apiFetch<any>(`/orders/${orderId}/items/${itemId}/complete`, {
    method: "PATCH",
    data: { production_completed },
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
  return apiFetch<string[]>(`/orders/export/recipients${qs}`);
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
