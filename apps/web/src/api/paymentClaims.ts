import { apiFetch } from "./client";
import type { PaymentMethod } from "./accounts";
import { billForRequest, fileUrl } from "./payments";

/** Money a CSM says the client paid (owner, 2026-12-29). It counts only once Accounts or an Admin approves it. */
export type ClaimKind = "ADVANCE" | "PARTIAL" | "BILL";
export type ClaimStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export interface PaymentClaim {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  order_id: number;
  invoice_id: number | null;
  kind: ClaimKind;
  amount: number;
  paid_on: string;
  method: PaymentMethod | null;
  reference: string | null;
  remarks: string;
  photo_name: string;
  status: ClaimStatus;
  submitted_by: number | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
  invoice: { id: number; invoice_no: string } | null;
  submitter: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  can_edit: boolean;
  can_decide: boolean;
}

export interface OrderClaims {
  claims: PaymentClaim[];
  can_add: boolean;
  received: number;
  short: number;
  receipt_to: string | null;
  bills: { id: number; invoice_no: string; due: number }[];
}

export interface ClaimRow extends PaymentClaim {
  order: { id: number; order_no: string; client_name: string; csm_name: string; value: number; tax: number; received: number; short: number; receipt_to: string | null };
}
export type ClaimView = "waiting" | "done";

export interface ClaimInput {
  kind: ClaimKind;
  invoice_id: number | null;
  amount: number;
  paid_on: string;
  method: PaymentMethod | null;
  reference: string;
  remarks: string;
}

export const fetchOrderClaims = (orderId: number) => apiFetch<OrderClaims>(`/billing/orders/${orderId}/claims`);
export const fetchClaims = (view: ClaimView) => apiFetch<{ claims: ClaimRow[]; waiting: number }>("/billing/claims", { params: { view } });

const SEND = { timeout: 300_000 };
export const createClaim = async (order_id: number, data: ClaimInput, photo: File) =>
  apiFetch<PaymentClaim>("/billing/claims", { method: "POST", data: { order_id, ...data, photo: await billForRequest(photo) }, ...SEND });
/** Edits a waiting claim, or corrects a rejected one and sends it again. Without a photo the old one stays. */
export const editClaim = async (id: number, data: ClaimInput, photo: File | null) =>
  apiFetch<PaymentClaim>(`/billing/claims/${id}`, { method: "PUT", data: { ...data, ...(photo ? { photo: await billForRequest(photo) } : {}) }, ...SEND });
export const cancelClaim = (id: number) => apiFetch(`/billing/claims/${id}/cancel`, { method: "POST" });

/** `updated_at` says which version was on screen, so a claim changed since is not decided unseen. */
export const approveClaim = (c: PaymentClaim, receipt: boolean) =>
  apiFetch<{ short: number; receipt_sent: string | null }>(`/billing/claims/${c.id}/approve`, { method: "POST", data: { seen_at: c.updated_at, receipt } });
export const rejectClaim = (c: PaymentClaim, reason: string, send_back = false) => apiFetch(`/billing/claims/${c.id}/reject`, { method: "POST", data: { seen_at: c.updated_at, reason, send_back } });

export const claimPhotoUrl = (c: Pick<PaymentClaim, "id" | "updated_at">) => fileUrl(`/billing/claims/${c.id}/photo?v=${encodeURIComponent(c.updated_at)}`);
