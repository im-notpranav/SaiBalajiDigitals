import { apiFetch } from "./client";
import type { GridSheet } from "@/lib/sheet-grid";

/** Uploaded sheets with rows still to correct, kept in Drafts (owner, 2026-12-25). */

export type FixKind = "ORDERS" | "RATES" | "ORDER_FORM" | "QUOTATION" | "RECCE" | "STAFF" | "CLIENT_LOGINS" | "MASTERS";

export const FIX_LABELS: Record<FixKind, string> = {
  ORDERS: "Bulk orders",
  RATES: "Rate card",
  ORDER_FORM: "Order form sheet",
  QUOTATION: "Quotation lines",
  RECCE: "Recce list",
  STAFF: "Staff sheet",
  CLIENT_LOGINS: "Client logins",
  MASTERS: "Master Library",
};

export interface FixData {
  sheets: GridSheet[];
  context?: Record<string, unknown>;
  /** Set by the server: passwords in the sheet were not kept. */
  passwords_removed?: boolean;
}

export interface UploadFix {
  id: number;
  kind: FixKind;
  file_name: string | null;
  /** The page it was uploaded on. */
  path: string;
  wrong_count: number;
  created_at: string;
  updated_at: string;
}
export type FullUploadFix = UploadFix & { data: FixData };

const BASE = "/upload-fixes";
export const fetchUploadFixes = () => apiFetch<{ fixes: UploadFix[] }>(BASE);
export const fetchUploadFix = (id: number) => apiFetch<{ fix: FullUploadFix }>(`${BASE}/${id}`);
export const createUploadFix = (data: { kind: FixKind; file_name?: string; path: string; wrong_count: number; data: FixData }) =>
  apiFetch<{ fix: UploadFix }>(BASE, { method: "POST", data });
export const changeUploadFix = (id: number, data: { wrong_count: number; data: FixData }) =>
  apiFetch<{ ok: true }>(`${BASE}/${id}`, { method: "PUT", data });
export const deleteUploadFix = (id: number) => apiFetch<{ ok: true }>(`${BASE}/${id}`, { method: "DELETE" });
