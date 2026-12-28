import { apiClient, apiFetch } from "./client";
import { nameFromHeader } from "./recces";

/**
 * Quotations / estimations (owner, 2026-12-14). A CSM quotes the clients they look after; the
 * Admin any client. Numbered SBDYYMMDD001; 18 % GST on the total; approved lines become an order.
 */

export type QuotationStatus = "DRAFT" | "SENT" | "APPROVED" | "LOST" | "CONVERTED";

export const QUOTATION_STATUS_LABELS: Record<QuotationStatus, string> = {
  DRAFT: "Draft",
  SENT: "Sent",
  APPROVED: "Approved",
  LOST: "Lost",
  CONVERTED: "Converted",
};

export interface QuotationLineInput {
  store_name: string;
  area_name: string;
  description: string;
  width_in: number;
  height_in: number;
  qty: number;
  rate: number;
  measurement_no?: string | null;
  recce_work_id?: number | null;
}

export interface QuotationLine extends QuotationLineInput {
  id: number;
  s_no: number;
  total_sft: number;
  amount: number;
  measurement_no: string | null;
  order_id: number | null;
  order_no: string | null;
}

export interface QuotationInput {
  /** Null for a lead's quotation: its company becomes a client when the order is made. */
  client_id: number | null;
  lead_id?: number | null;
  /** The client's request it is made for. */
  request_id?: number | null;
  to_address: string;
  to_gstin: string;
  attn_title: "Mr." | "Ms.";
  attn_name: string;
  subject: string;
  quote_date?: string;
  items: QuotationLineInput[];
}

export interface Quotation extends Omit<QuotationInput, "items" | "lead_id" | "request_id"> {
  id: number;
  /** Only while that request is being worked on: its order is then linked to it. */
  request_id: number | null;
  lead: { id: number; lead_no: string; status: string } | null;
  quote_no: string;
  /** 0 until a sent quotation is edited for the client; then Rev 1, Rev 2 (2026-12-16). */
  revision: number;
  status: QuotationStatus;
  client_name: string;
  client_label: string;
  quote_date: string;
  total: number;
  gst: number;
  grand_total: number;
  creator: { id: number; name: string; phone: string | null };
  sent_at: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  items: QuotationLine[];
  can_edit: boolean;
  /** False for a backup CSM the admin has not ticked for conversion. */
  can_convert: boolean;
}

export interface QuotationRow {
  id: number;
  lead_no: string | null;
  quote_no: string;
  status: QuotationStatus;
  client_name: string;
  client_label: string;
  subject: string;
  quote_date: string;
  lines: number;
  grand_total: number;
  creator: { id: number; name: string };
}

export interface QuotationList {
  total: number;
  page: number;
  page_size: number;
  quotations: QuotationRow[];
}

export interface QuotableClient {
  id: number;
  /** The client's number, SBDC001. */
  code: string | null;
  name: string;
  short_name: string | null;
  address: string | null;
  gstin: string | null;
  contact_person: string | null;
}

export interface QuotationOptions {
  clients: QuotableClient[];
  media: string[];
  /** Every active Location: a line's area must be one of them. */
  areas: string[];
}

export interface RecceLine extends QuotationLineInput {
  recce_work_id: number;
  measurement_no: string;
  recce_no: string | null;
  placement: string;
}

export interface UploadedLine {
  row: number;
  store_name: string;
  area_name: string;
  description: string;
  width_in: number;
  height_in: number;
  qty: number;
  rate: number | null;
}

/** The text on every quotation PDF, set by the Admin in Settings. */
export interface QuotationText {
  from_company: string;
  from_address: string;
  from_gstin: string;
  intro: string;
  validity_days: number;
  tagline: string;
  terms: string;
  bank: string;
  closing: string;
  office_phone: string;
  branches: string;
  offices: string;
  care_phone: string;
  email: string;
  website: string;
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const fetchQuotations = (f: { q?: string; status?: QuotationStatus | ""; page?: number }) =>
  apiFetch<QuotationList>("/quotations", {
    params: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "" && v != null)),
  });
export const fetchQuotation = (id: number) => apiFetch<Quotation>(`/quotations/${id}`);
export const fetchQuotationOptions = () => apiFetch<QuotationOptions>("/quotations/options");
/** The client's card rates, keyed by media name in lower case. */
export const fetchClientRates = (clientId: number) =>
  apiFetch<{ rates: Record<string, number> }>("/quotations/rates", {
    params: { client_id: clientId },
  });
export const fetchRecceLines = (ids: number[]) =>
  apiFetch<{ client_id: number | null; lead_id: number | null; lines: RecceLine[] }>("/quotations/recce-lines", {
    params: { ids: ids.join(",") },
  });

export const createQuotation = (body: QuotationInput) =>
  apiFetch<Quotation>("/quotations", { method: "POST", data: body });
export const updateQuotation = (id: number, body: QuotationInput) =>
  apiFetch<Quotation>(`/quotations/${id}`, { method: "PUT", data: body });
export const deleteQuotation = (id: number) =>
  apiFetch<{ ok: true }>(`/quotations/${id}`, { method: "DELETE" });
export const setQuotationStatus = (id: number, status: Exclude<QuotationStatus, "CONVERTED">) =>
  apiFetch<Quotation>(`/quotations/${id}/status`, { method: "PUT", data: { status } });
export const markQuotationConverted = (id: number, order_id: number, item_ids: number[]) =>
  apiFetch<Quotation>(`/quotations/${id}/converted`, {
    method: "POST",
    data: { order_id, item_ids },
  });

export async function importQuotationLines(file: File) {
  const res = await apiClient.post<{
    lines: UploadedLine[];
    problems: string[];
    errors?: { row: number; message: string; col?: number }[];
  }>(
    "/quotations/import-lines",
    file,
    { headers: { "Content-Type": "application/octet-stream" } },
  );
  return res.data;
}

async function getFile(url: string, fallback: string, type: string): Promise<File> {
  const res = await apiClient.get<Blob>(url, { responseType: "blob", timeout: 60_000 });
  const name = nameFromHeader(String(res.headers["content-disposition"] ?? "")) ?? fallback;
  return new File([res.data], name, { type });
}

export const quotationPdf = (id: number) =>
  getFile(`/quotations/${id}/pdf`, `quotation-${id}.pdf`, "application/pdf");
export const quotationXlsx = (id: number) =>
  getFile(`/quotations/${id}/xlsx`, `quotation-${id}.xlsx`, XLSX);
/** The sheet for one client or lead: its name filled in, with pick-lists (2026-12-27). */
export const quotationLinesTemplate = (company: { client_id: number } | { lead_id: number }) =>
  getFile(`/quotations/lines-template?${new URLSearchParams(Object.entries(company).map(([k, v]) => [k, String(v)]))}`, "Quotation lines template.xlsx", XLSX);

export const fetchQuotationText = () => apiFetch<QuotationText>("/quotations/settings/text");
export const saveQuotationText = (t: QuotationText) =>
  apiFetch<QuotationText>("/quotations/settings/text", { method: "PUT", data: t });

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** SFT and amount the way the server works them out, to show while typing. */
export function lineFigures(w: number, h: number, qty: number, rate: number, perPiece = false) {
  const total_sft = r2(((w * h) / 144) * qty);
  return { total_sft, amount: r2((perPiece ? qty : total_sft) * rate) };
}

export function quoteTotals(amounts: number[]) {
  const total = r2(amounts.reduce((a, b) => a + b, 0));
  const gst = r2(total * 0.18);
  return { total, gst, grand_total: r2(total + gst) };
}
