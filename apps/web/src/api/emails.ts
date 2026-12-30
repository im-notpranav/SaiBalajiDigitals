import { apiFetch } from "./client";

export type EmailStatus = "QUEUED" | "SENT" | "FAILED";
export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = { QUEUED: "Waiting", SENT: "Sent", FAILED: "Failed" };

/** What can go to a client by email. */
export type EmailAbout = { kind: "quotation" | "invoice"; id: number };
const pathOf = (a: EmailAbout) => (a.kind === "quotation" ? `/quotations/${a.id}/email` : `/billing/invoices/${a.id}/email`);

export interface EmailDraft {
  /** False when no mail service is set up on the server. */
  ready: boolean;
  to: string;
  cc: string[];
  subject: string;
  message: string;
  file: string;
  sent: { id: number; to_email: string; status: EmailStatus; error: string | null; created_at: string; sender: { name: string } | null }[];
}

export const fetchEmailDraft = (a: EmailAbout) => apiFetch<EmailDraft>(pathOf(a));
export const sendClientEmail = (a: EmailAbout, data: { to: string; cc: string[]; subject: string; message: string }) =>
  apiFetch<{ message: string }>(pathOf(a), { method: "POST", data });

export interface EmailLogRow {
  id: number;
  kind: string;
  to_email: string;
  cc: string[];
  subject: string;
  status: EmailStatus;
  attempts: number;
  error: string | null;
  created_at: string;
  sent_at: string | null;
  sender: { name: string } | null;
  files: string[];
  can_retry: boolean;
}
export interface EmailLog {
  ready: boolean;
  emails: EmailLogRow[];
  total: number;
  page: number;
  page_size: number;
  counts_30d: Record<EmailStatus, number>;
}

export function fetchEmailLog(p: { status?: EmailStatus | ""; q?: string; page?: number }) {
  const qs = new URLSearchParams();
  if (p.status) qs.set("status", p.status);
  if (p.q) qs.set("q", p.q);
  if (p.page && p.page > 1) qs.set("page", String(p.page));
  const s = qs.toString();
  return apiFetch<EmailLog>(`/emails${s ? `?${s}` : ""}`);
}
export const retryEmail = (id: number) => apiFetch<{ message: string }>(`/emails/${id}/retry`, { method: "POST" });
