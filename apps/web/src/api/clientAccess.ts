import { apiFetch } from "./client";

/** Borrowing another CSM's client for one order (change list 2026-12-20 C). */

export type ClientAccessStatus = "PENDING" | "APPROVED" | "REJECTED" | "USED" | "CANCELLED";

export interface ClientAccessAsk {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  status: ClientAccessStatus;
  reason: string | null;
  decision_note: string | null;
  decided_at: string | null;
  used_at: string | null;
  created_at: string;
  client: { id: number; name: string; short_name: string | null };
  requester: { id: number; name: string };
  owner: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  usedOrder: { id: number; order_no: string } | null;
}

export interface ClientAccessLists {
  /** For a CSM: asks for their clients. For an admin: every ask still waiting. */
  asked_of_me: ClientAccessAsk[];
  my_asks: ClientAccessAsk[];
  /** For an admin: the last 50 answered. */
  recent: ClientAccessAsk[];
}

export interface BorrowableClient {
  id: number;
  name: string;
  short_name: string | null;
  owner: { id: number; name: string } | null;
}

export const fetchClientAccess = () => apiFetch<ClientAccessLists>("/client-access");
export const fetchBorrowableClients = () => apiFetch<BorrowableClient[]>("/client-access/clients");
export const askClientAccess = (client_id: number, reason?: string, return_id?: number) =>
  apiFetch<ClientAccessAsk>("/client-access", { method: "POST", data: { client_id, reason: reason || undefined, return_id } });
export const approveClientAccess = (id: number) =>
  apiFetch<ClientAccessAsk>(`/client-access/${id}/approve`, { method: "POST", data: {} });
export const rejectClientAccess = (id: number, note: string, send_back = false) =>
  apiFetch<ClientAccessAsk>(`/client-access/${id}/reject`, { method: "POST", data: { note, send_back } });
export const cancelClientAccess = (id: number) =>
  apiFetch<{ ok: true }>(`/client-access/${id}/cancel`, { method: "POST" });
