import { apiFetch } from "./client";

/**
 * Order-number blocks: a client with an order open too long (default 90 days) or a bill unpaid
 * too long (default 120 days) takes no new order from a CSM until the admin allows one.
 */

export interface BlockReason {
  kind: "PENDING_ORDER" | "UNPAID_INVOICE";
  order_id: number;
  order_no: string;
  invoice_no?: string;
  since: string;
  days: number;
  limit: number;
  /** The other branch it is of, when the reader cannot open it. */
  branch?: string;
}

export interface BlockState {
  client_name: string;
  blocked: boolean;
  reasons: BlockReason[];
  settings: { block_orders: boolean; pending_block_days: number; payment_block_days: number } | null;
  exception: { id: number; decided_at: string | null; expires_at: string | null } | null;
  pending_request: { id: number; created_at: string } | null;
  /** The admin released the hold for every CSM of this client. */
  release: HoldRelease | null;
}

export interface HoldRelease {
  /** Null: no count, only the date limits it. */
  orders_left: number | null;
  /** Null: no date, only the count limits it. */
  until: string | null;
  note: string | null;
}

export type ExceptionStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface BlockException {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  client_name: string;
  reason: string;
  status: ExceptionStatus;
  requester: { id: number; name: string; username: string } | null;
  decider: { id: number; name: string } | null;
  decided_at: string | null;
  decision_note: string | null;
  used_at: string | null;
  used_order_id: number | null;
  used_order_no: string | null;
  expired: boolean;
  created_at: string;
  reasons?: BlockReason[];
}

export interface ClientBlockSettings {
  id: number;
  name: string;
  code: string | null;
  block_orders: boolean;
  pending_block_days: number;
  payment_block_days: number;
  csmUser: { id: number; name: string } | null;
  release: HoldRelease | null;
}

const BASE = "/order-blocks";

export const checkOrderBlock = (client: string) => apiFetch<BlockState>(`${BASE}/check?client=${encodeURIComponent(client)}`);

export const requestBlockException = (client_name: string, reason: string, return_id?: number) =>
  apiFetch<{ exception: BlockException }>(`${BASE}/exceptions`, { method: "POST", data: { client_name, reason, return_id } });

export const withdrawBlockException = (id: number) => apiFetch<{ ok: true }>(`${BASE}/exceptions/${id}`, { method: "DELETE" });

export const fetchBlockExceptions = (status?: ExceptionStatus) =>
  apiFetch<{ exceptions: BlockException[] }>(`${BASE}/exceptions${status ? `?status=${status}` : ""}`);

export const fetchBlockExceptionCount = () => apiFetch<{ pending: number }>(`${BASE}/exceptions/count`);

export const approveBlockException = (id: number, note?: string) =>
  apiFetch<{ exception: BlockException }>(`${BASE}/exceptions/${id}/approve`, { method: "POST", data: { note: note || null } });

export const rejectBlockException = (id: number, note: string, send_back = false) =>
  apiFetch<{ exception: BlockException }>(`${BASE}/exceptions/${id}/reject`, { method: "POST", data: { note, send_back } });

export const fetchClientBlockSettings = () => apiFetch<{ clients: ClientBlockSettings[] }>(`${BASE}/clients`);

export const updateClientBlockSettings = (id: number, data: Partial<Pick<ClientBlockSettings, "block_orders" | "pending_block_days" | "payment_block_days">>) =>
  apiFetch<{ client: ClientBlockSettings }>(`${BASE}/clients/${id}`, { method: "PUT", data });

/** Let new orders through the hold: for N orders, until a day (YYYY-MM-DD), or both. */
export const setHoldRelease = (id: number, data: { orders: number | null; until: string | null; note: string | null }) =>
  apiFetch<{ client: ClientBlockSettings }>(`${BASE}/clients/${id}/release`, { method: "PUT", data });

export const clearHoldRelease = (id: number) => apiFetch<{ client: ClientBlockSettings }>(`${BASE}/clients/${id}/release`, { method: "DELETE" });

/** "3 orders left · until 20 Dec" */
export const releaseText = (r: HoldRelease) =>
  [
    r.orders_left != null ? `${r.orders_left} order${r.orders_left === 1 ? "" : "s"} left` : null,
    r.until ? `until ${new Date(r.until).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

export const blockReasonText = (r: BlockReason) =>
  r.kind === "PENDING_ORDER"
    ? `${r.order_no} still open after ${r.days} days (limit ${r.limit})`
    : `Invoice ${r.invoice_no} on ${r.order_no} unpaid after ${r.days} days (limit ${r.limit})`;
