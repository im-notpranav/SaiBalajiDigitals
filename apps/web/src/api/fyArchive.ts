import { apiDownload, apiFetch } from "@/api/client";

/** One FY older than the previous FY: its mail, download and removal so far. */
export interface FyArchiveYear {
  year: number;
  label: string;
  record: {
    mailed_at?: string;
    mailed_to?: string;
    mail_error?: string;
    mail_tried_at?: string;
    downloaded_at?: string;
    downloaded_by?: string;
    purged_at?: string;
    purged_by?: string;
    purged?: Record<string, number>;
  };
  /** What removing it would take away; null once removed. */
  preview: {
    orders: number;
    orders_removed: number;
    orders_kept: number;
    field_jobs: number;
    payment_requests: number;
    leave: number;
    overtime: number;
    day_sheets: number;
  } | null;
}

export interface FyArchiveOverview {
  /** The two FYs the software keeps: current and previous. */
  kept: [string, string];
  next: { label: string; on: string };
  admin_email: string | null;
  email_ready: boolean;
  years: FyArchiveYear[];
}

/** The financial-year archive (owner, 2026-12-12). Super admin only. */
export const fetchFyArchive = () => apiFetch<FyArchiveOverview>("/fy-archive");
export const downloadFyArchive = (year: number) => apiDownload(`/fy-archive/${year}/download`);
export const mailFyArchive = (year: number) =>
  apiFetch<{ mailed_to: string }>(`/fy-archive/${year}/mail`, { method: "POST" });
export const removeFyYear = (year: number, confirm: string) =>
  apiFetch<{ removed: Record<string, number> }>(`/fy-archive/${year}/remove`, { method: "POST", data: { confirm } });
/** Years already removed, which the FY picker leaves out. Anyone signed in. */
export const fetchPurgedYears = () => apiFetch<{ purged: number[] }>("/fy-archive/years");
