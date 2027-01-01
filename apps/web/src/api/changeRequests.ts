import { apiFetch } from "./client";

export type ChangeRequestKind = "LINE_EDIT" | "COMBINE_ORDERS" | "RATE_CHANGE" | "REOPEN" | "CANCEL_ORDER" | "OTHER";
/** RETURNED: refused to be corrected and sent again. */
export type ChangeRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "RETURNED" | "CANCELLED";

export interface ChangeRequest {
  id: number;
  order_id: number;
  kind: ChangeRequestKind;
  status: ChangeRequestStatus;
  reason: string;
  summary: string;
  other_order_id: number | null;
  requester: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  order: { id: number; order_no: string; client_name: string; created_by: number | null; creator_name: string; status: string };
}

/** One row of the admin's queue: a change request, a whole-order Extra / Less, or a line remark. */
export interface QueueRow {
  source: "change" | "adjustment" | "line_remark";
  id: number;
  kind: string;
  label: string;
  status: string;
  order: { id: number; order_no: string; client_name: string; created_by: number | null; creator_name: string };
  reason: string;
  summary: string;
  amount: number | null;
  store_id: number | null;
  /** The line a line remark is on. */
  item_id: number | null;
  /** A change request's own data: a LineEditPayload, or a rate change's lines. */
  payload: unknown;
  /** A line made again: the request is the new line, `of_id` the old one. `begun`: printing has started. */
  redo?: { kind: "REPRINT" | "URGENT_REPRINT" | "WARRANTY"; state: string; of_id: number | null; s_no: number; begun: boolean; original_charge?: number } | null;
  other_order_id: number | null;
  requester: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
}

/** A RATE_CHANGE request's lines: the CSM's rate and the rate card's. */
export interface RateChangePayload {
  items: { id: number; asked: number; card: number }[];
}

export interface LineEditLine {
  id?: number;
  store_id?: number;
  media: string;
  width_inches: number;
  height_inches: number;
  qty: number;
  rate: number;
}

export interface LineEditPayload {
  client_name?: string;
  stores?: { id: number; store_name?: string; location?: string }[];
  new_stores?: { store_name: string; location: string; po_number?: string | null; items: Omit<LineEditLine, "id" | "store_id">[] }[];
  items?: LineEditLine[];
  remove_item_ids?: number[];
  /** Kilometres and rate, when a store moves Out of Base City. */
  transport?: { km: number; rate: number } | null;
}

export type NewChangeRequest =
  | { kind: "LINE_EDIT"; reason: string; payload: LineEditPayload }
  | { kind: "COMBINE_ORDERS"; reason: string; other_order_id: number }
  | { kind: "REOPEN"; reason: string }
  | { kind: "CANCEL_ORDER"; reason: string }
  | { kind: "OTHER"; reason: string };

export const createChangeRequest = (orderId: number, data: NewChangeRequest & { return_id?: number }) =>
  apiFetch<{ request: ChangeRequest }>(`/orders/${orderId}/change-requests`, { method: "POST", data });

export const fetchOrderChangeRequests = (orderId: number) =>
  apiFetch<{ requests: ChangeRequest[] }>(`/orders/${orderId}/change-requests`);

export const fetchCombineOptions = (orderId: number) =>
  apiFetch<{ orders: { id: number; order_no: string; date: string; creator_name: string; _count: { stores: number; items: number } }[] }>(
    `/orders/${orderId}/combine-options`,
  );

export const fetchChangeQueue = (status: "pending" | "decided") =>
  apiFetch<{ requests: QueueRow[] }>(`/change-requests?status=${status}`);

/** One request of the queue, for the compare page. */
export const fetchChangeRequestView = (source: string, id: number) =>
  apiFetch<{ request: QueueRow }>(`/change-requests/view/${source}/${id}`);

export const approveChangeRequest = (id: number, note?: string) =>
  apiFetch<{ request: ChangeRequest }>(`/change-requests/${id}/approve`, { method: "POST", data: { note: note || null } });

export const rejectChangeRequest = (id: number, note: string, send_back = false) =>
  apiFetch<{ request: ChangeRequest }>(`/change-requests/${id}/reject`, { method: "POST", data: { note, send_back } });

/** An amount, a line remark or a close short, back to whoever asked to correct it. */
export const sendBackOrderAsk = (source: "adjustment" | "line_remark" | "close_short", id: number, note: string) =>
  apiFetch<{ ok: true }>(`/change-requests/${source}/${id}/send-back`, { method: "POST", data: { note } });

export const cancelChangeRequest = (id: number) =>
  apiFetch<{ request: ChangeRequest }>(`/change-requests/${id}/cancel`, { method: "POST" });

/** CSM: ask for Reprint, Sample, Under Warranty, Free of Cost or Other on one saved line. */
export type ReprintItem = Omit<LineEditLine, "id" | "store_id">;
type LineRemarkRequest =
  | { type: "Reprint"; urgent: boolean; reason: string; reprint_item: ReprintItem }
  | { type: "Sample" | "UnderWarranty" | "FreeOfCost" | "Recce" | "Other"; reason: string };
export const requestLineRemark = (orderId: number, itemId: number, data: LineRemarkRequest) =>
  apiFetch<any>(`/orders/${orderId}/items/${itemId}/adjustment-request`, { method: "POST", data });
