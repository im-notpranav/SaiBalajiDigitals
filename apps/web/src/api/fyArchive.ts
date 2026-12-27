import { apiClient, apiFetch } from "@/api/client";

/** One FY older than the previous FY: its mail, download and removal so far. */
export interface FyArchiveYear {
  year: number;
  label: string;
  record: {
    mailed_at?: string;
    mailed_to?: string;
    mail_error?: string;
    mail_tried_at?: string;
    /** Full backups made, newest first. */
    backups?: FyBackup[];
    restored_at?: string;
    restored_by?: string;
    purged_at?: string;
    purged_by?: string;
    purged?: Record<string, number>;
  };
  /** The full backup waiting on the server for a day, to download. */
  backup_file: { size: number; digest: string } | null;
  /** Whether this removed year can be put back from its backup file. */
  restorable: boolean;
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
    attendance: number;
    recces: number;
    quotations: number;
    leads: number;
    client_requests: number;
    fuel_fills: number;
  } | null;
}

export interface FyBackup {
  digest: string;
  size: number;
  made_at: string;
  made_by: string;
  records: number;
  files: number;
  /** Files on record that were not found in storage. */
  missing: number;
}

/** The backup or restore running on the server, or the last one. */
export interface FyJob {
  kind: "backup" | "restore";
  year: number;
  state: "running" | "done" | "failed";
  step: string;
  done: number;
  total: number;
  error?: string;
  note?: string;
}

export interface FyArchiveOverview {
  /** The two FYs the software keeps: current and previous. */
  kept: [string, string];
  next: { label: string; on: string };
  admin_email: string | null;
  email_ready: boolean;
  years: FyArchiveYear[];
  job: FyJob | null;
}

/** The financial-year archive (owner, 2026-12-12). Super admin only. */
export const fetchFyArchive = () => apiFetch<FyArchiveOverview>("/fy-archive");
export const fetchFyJob = () => apiFetch<{ job: FyJob | null }>("/fy-archive/job");
export const makeFyBackup = (year: number) =>
  apiFetch<{ job: FyJob }>(`/fy-archive/${year}/backup`, { method: "POST" });
/** Opened by the browser itself, so a file of any size goes straight to the disk. */
export const fyBackupUrl = (year: number) =>
  `${apiClient.defaults.baseURL}/fy-archive/${year}/backup/file`;
export const mailFyArchive = (year: number) =>
  apiFetch<{ mailed_to: string }>(`/fy-archive/${year}/mail`, { method: "POST" });
/** `digest` is worked out from the saved backup file: proof that it is on this computer, whole. */
export const removeFyYear = (year: number, confirm: string, digest: string) =>
  apiFetch<{ removed: Record<string, number> }>(`/fy-archive/${year}/remove`, {
    method: "POST",
    data: { confirm, digest },
    timeout: 600_000,
  });

/** The size the server hashes and takes files in (PIECE in services/fy-backup.ts). */
const PIECE = 16 * 1024 * 1024;

/** SHA-256 over the SHA-256 of each piece, so a file of any size is checked without loading it whole. */
export async function fileDigest(file: File, onProgress: (share: number) => void): Promise<string> {
  if (!crypto.subtle)
    throw new Error("This browser can check the file only on the secure (https) site.");
  const parts: Uint8Array[] = [];
  for (let at = 0; at < file.size; at += PIECE) {
    parts.push(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", await file.slice(at, at + PIECE).arrayBuffer()),
      ),
    );
    onProgress(Math.min(1, (at + PIECE) / file.size));
  }
  const all = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
  const out = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Sends a removed year's backup to the server in pieces and starts putting it back. */
export async function restoreFyYear(
  year: number,
  file: File,
  onProgress: (step: string, share: number) => void,
) {
  const digest = await fileDigest(file, (n) => onProgress("Checking the file", n));
  const { upload_id } = await apiFetch<{ upload_id: string }>(`/fy-archive/${year}/restore`, {
    method: "POST",
    data: { digest, size: file.size },
  });
  for (let at = 0; at < file.size; at += PIECE) {
    onProgress("Uploading", at / file.size);
    const send = () =>
      apiFetch(`/fy-archive/${year}/restore/${upload_id}/piece?at=${at}`, {
        method: "POST",
        data: file.slice(at, at + PIECE),
        headers: { "Content-Type": "application/octet-stream" },
      });
    // A piece lost on the way is sent again; the server knows one it already has.
    await send().catch((err) => {
      if (err?.response) throw err;
      return send();
    });
  }
  return apiFetch<{ job: FyJob }>(`/fy-archive/${year}/restore/${upload_id}/start`, {
    method: "POST",
  });
}
/** Years already removed, which the FY picker leaves out. Anyone signed in. */
export const fetchPurgedYears = () => apiFetch<{ purged: number[] }>("/fy-archive/years");
