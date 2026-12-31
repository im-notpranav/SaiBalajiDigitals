import { apiFetch } from "./client";

export type EmailStatus = "QUEUED" | "SENT" | "FAILED";
export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = { QUEUED: "Waiting", SENT: "Sent", FAILED: "Failed" };

/** What can go to a client by email. */
export type EmailAbout = { kind: "quotation" | "invoice" | "receipt" | "statement"; id: number };
/** The id is the payment's for a receipt, and the client's for a statement. */
const PATHS = { quotation: "/quotations", invoice: "/billing/invoices", receipt: "/billing/payments", statement: "/billing/statements" } as const;
const pathOf = (a: EmailAbout) => `${PATHS[a.kind]}/${a.id}/email`;

export interface EmailDraft {
  /** False when no mail service is set up on the server. */
  ready: boolean;
  to: string;
  cc: string[];
  subject: string;
  message: string;
  /** Null when the email carries no file. */
  file: string | null;
  /** The figures under the message, and a statement's invoices. Each cell is its text and a small second line. */
  facts?: [string, string][];
  table?: { head: string[]; rows: string[][][] };
  sent: { id: number; to_email: string; status: EmailStatus; error: string | null; created_at: string; sender: { name: string } | null }[];
}

export const fetchEmailDraft = (a: EmailAbout) => apiFetch<EmailDraft>(pathOf(a));
export const sendClientEmail = (a: EmailAbout, data: { to: string; cc: string[]; subject: string; message: string }) =>
  apiFetch<{ message: string }>(pathOf(a), { method: "POST", data });

export interface StatementClient {
  client_id: number;
  client_name: string;
  has_email: boolean;
  bills: number;
  total: number;
  overdue: number;
  last_sent_at: string | null;
}
export const fetchStatements = () => apiFetch<{ clients: StatementClient[] }>("/billing/statements");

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
