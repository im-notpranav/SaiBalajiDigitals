import { apiFetch } from "./client";

/** Credit notes on a bill, and the bill's papers (owner, 2026-12-30). */

type Person = { id: number; name: string } | null;
export type CreditKind = "REBILL" | "REDUCE";
export type CreditStatus = "REQUESTED" | "APPROVED" | "ISSUED" | "REJECTED" | "CANCELLED";
export interface CreditNote {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  kind: CreditKind;
  status: CreditStatus;
  /** Before tax. */
  amount: number;
  tax_amount: number;
  total: number;
  reason: string;
  created_at: string;
  asked_by: Person;
  decided_by: Person;
  decided_at: string | null;
  decision_note: string | null;
  note_no: string | null;
  issued_on: string | null;
  issued_by: Person;
  bill: { id: number; invoice_no: string; billing_date: string | null; total: number; tax_amount: number; payable: number; received: number };
  order: { id: number; order_no: string; client_name: string; csm_name: string };
  can_cancel: boolean;
  can_decide: boolean;
  can_issue: boolean;
}
export type CreditView = "waiting" | "issue" | "done";

export interface Papers {
  second_copy_on: string | null;
  grn_needed: boolean;
  grn_no: string | null;
  grn_received_on: string | null;
}
export interface CreditBill extends Papers {
  id: number;
  invoice_no: string;
  bill_amount: number;
  tax_amount: number;
  credited: number;
  payable: number;
  /** Before tax: the most that may still be credited. */
  room: number;
  can_ask: boolean;
  notes: CreditNote[];
}

const BASE = "/billing/credit-notes";
export const fetchCreditNotes = (view: CreditView) =>
  apiFetch<{ view: CreditView; counts: Record<CreditView, number>; notes: CreditNote[] }>(BASE, { params: { view } });
export const fetchOrderCredits = (orderId: number) => apiFetch<{ bills: CreditBill[]; can_rebill: boolean }>(`/billing/orders/${orderId}/credit-notes`);
export const askCreditNote = (data: { invoice_id: number; kind: CreditKind; amount: number; reason: string; return_id?: number }) => apiFetch<CreditNote>(BASE, { method: "POST", data });
export const decideCreditNote = (id: number, how: "approve" | "reject" | "back" | "cancel", reason?: string) =>
  apiFetch<CreditNote>(`${BASE}/${id}/${how === "back" ? "reject" : how}`, { method: "POST", data: how === "approve" ? { note: reason || null } : { reason: reason || null, send_back: how === "back" } });
export const issueCreditNote = (id: number, data: { note_no: string; issued_on: string; tax_amount: number }) => apiFetch<CreditNote>(`${BASE}/${id}/issue`, { method: "POST", data });
export const saveBillPapers = (invoice_ids: number[], data: Partial<Papers>) => apiFetch<{ count: number }>("/billing/bill-papers", { method: "PUT", data: { invoice_ids, ...data } });
