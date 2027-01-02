import { openFile } from "./accounts";
import { apiFetch } from "./client";

/** Credit notes on a bill, and the bill's papers (owner, 2026-12-30). For line items or a lump sum, with files (owner, 2027-01-02). */

type Person = { id: number; name: string } | null;
export type CreditKind = "REBILL" | "REDUCE";
export type CreditStatus = "REQUESTED" | "APPROVED" | "ISSUED" | "REJECTED" | "CANCELLED";
export interface CreditNoteFile {
  id: number;
  file_name: string;
  mime: string;
  size_bytes: number;
  created_at: string;
  uploader: Person;
  can_remove: boolean;
}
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
  /** Given by the Accountant as they asked, or at issue. It counts only once the status is ISSUED. */
  note_no: string | null;
  issued_on: string | null;
  issued_by: Person;
  issued_at: string | null;
  /** The line items it is for; none for a lump sum. */
  lines: { id: number; order_item_id: number | null; media: string; amount: number; s_no: number | null; store: string | null }[];
  files: CreditNoteFile[];
  can_attach: boolean;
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
/** A line item the bill covers. Amounts are before tax. */
export interface CreditLine {
  id: number;
  s_no: number;
  store: string;
  media: string;
  width: number;
  height: number;
  qty: number;
  amount: number;
  /** The most that may still be credited on it. */
  left: number;
}
export interface CreditBill extends Papers {
  id: number;
  invoice_no: string;
  billing_date: string | null;
  promo_name: string | null;
  made_by_name: string | null;
  is_cash: boolean;
  /** The stores the bill names; none for a bill by amount. */
  stores: { id: number; s_no: number; store_name: string; location: string }[];
  lines: CreditLine[];
  bill_amount: number;
  tax_amount: number;
  credited: number;
  payable: number;
  /** Before tax: the most that may still be credited. */
  room: number;
  room_tax: number;
  can_ask: boolean;
  notes: CreditNote[];
}
export interface OrderCredits {
  order_no: string;
  client_name: string;
  /** Who a cash customer's order is for. */
  cash_name: string | null;
  bills: CreditBill[];
  can_rebill: boolean;
  /** Accounts may give the number and date at once; approval then issues it. */
  can_number: boolean;
}
export interface CreditAsk {
  invoice_id: number;
  kind: CreditKind;
  /** A lump sum. Left out when `lines` are sent. */
  amount?: number;
  lines?: { order_item_id: number; amount: number }[];
  reason: string;
  note_no?: string;
  issued_on?: string;
  tax_amount?: number;
  return_id?: number;
}

const BASE = "/billing/credit-notes";
export const fetchCreditNotes = (view: CreditView) =>
  apiFetch<{ view: CreditView; counts: Record<CreditView, number>; notes: CreditNote[] }>(BASE, { params: { view } });
export const fetchOrderCredits = (orderId: number) => apiFetch<OrderCredits>(`/billing/orders/${orderId}/credit-notes`);
export const askCreditNote = (data: CreditAsk) => apiFetch<CreditNote>(BASE, { method: "POST", data });
export const decideCreditNote = (id: number, how: "approve" | "reject" | "back" | "cancel", reason?: string) =>
  apiFetch<CreditNote>(`${BASE}/${id}/${how === "back" ? "reject" : how}`, { method: "POST", data: how === "approve" ? { note: reason || null } : { reason: reason || null, send_back: how === "back" } });
export const issueCreditNote = (id: number, data: { note_no: string; issued_on: string; tax_amount: number }) => apiFetch<CreditNote>(`${BASE}/${id}/issue`, { method: "POST", data });

export const addNoteFile = (id: number, file: File) =>
  apiFetch<CreditNoteFile>(`${BASE}/${id}/files`, { method: "POST", params: { name: file.name }, data: file, headers: { "Content-Type": "application/octet-stream" } });
export const removeNoteFile = (id: number, fileId: number) => apiFetch(`${BASE}/${id}/files/${fileId}`, { method: "DELETE" });
export const openNoteFile = (id: number, file: { id: number; mime: string }) => openFile(`${BASE}/${id}/files/${file.id}`, file.mime);

export const saveBillPapers = (invoice_ids: number[], data: Partial<Papers>) => apiFetch<{ count: number }>("/billing/bill-papers", { method: "PUT", data: { invoice_ids, ...data } });
