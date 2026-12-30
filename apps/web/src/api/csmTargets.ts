import { apiFetch } from "./client";

/** CSM targets and incentive (owner, 2026-12-30). A salary comes to the Super Admin alone. */

export type IncentiveState = "NONE" | "OPEN" | "ELIGIBLE" | "NOT_ELIGIBLE" | "PAID";
export interface TargetRow {
  key: string;
  user_id: number | null;
  name: string;
  /** YYYY-MM */
  month: string;
  target: number | null;
  billed: number;
  credit: number;
  achieved: number;
  percent: number | null;
  excess: number;
  /** By the slabs. */
  calculated: number;
  incentive: {
    id: number | null;
    state: IncentiveState;
    amount: number;
    reason: string | null;
    paid_on: string | null;
    decided_by: string | null;
    changed: boolean;
    recovered: number;
    to_recover: number;
    waived: number;
  };
  /** Brought in from the owner's Excel file. */
  past: boolean;
}
export interface Slab {
  upto: number | null;
  percent: number;
}
export interface Targets {
  month: string;
  rows: TargetRow[];
  year: TargetRow[];
  slabs: Slab[];
  can_decide: boolean;
}
export interface TopClient {
  client: string;
  billed: number;
  last_year: number;
  bills: number;
}
interface SetupEntry {
  id: number;
  from: string;
  salary: number;
  multiplier: number;
  target: number;
  set_by: string | null;
}
export interface SetupPerson {
  id: number;
  name: string;
  is_active: boolean;
  now: SetupEntry | null;
  history: SetupEntry[];
}
export interface PastRow {
  name: string;
  month: string;
  target: number;
  billed: number;
  incentive: number;
  paid: number | null;
  remarks: string | null;
  user_id: number | null;
}
export type PastPreviewRow = PastRow & { row: number; problem?: string; saved: boolean };

const BASE = "/csm-targets";
export const fetchTargets = (month: string) => apiFetch<Targets>(BASE, { params: { month } });
export const fetchTopClients = (from?: string, to?: string) => apiFetch<{ from: string; to: string; clients: TopClient[] }>(`${BASE}/top-clients`, { params: { from, to } });
export const decideIncentive = (data: { user_id: number; month: string; eligible: boolean; reason: string | null; amount?: number }) => apiFetch(`${BASE}/incentives`, { method: "POST", data });
export const payIncentive = (id: number, paid_on: string) => apiFetch<{ paid: number; recovered: number }>(`${BASE}/incentives/${id}/paid`, { method: "POST", data: { paid_on } });
export const waiveIncentive = (id: number, reason: string) => apiFetch<{ waived: number }>(`${BASE}/incentives/${id}/waive`, { method: "POST", data: { reason } });
export const settlePast = (id: number, data: { eligible: boolean; paid?: number; reason: string | null }) => apiFetch(`${BASE}/past/${id}`, { method: "PATCH", data });

export const fetchSlabs = () => apiFetch<{ slabs: Slab[] }>(`${BASE}/slabs`);
export const saveSlabs = (slabs: Slab[]) => apiFetch<{ slabs: Slab[] }>(`${BASE}/slabs`, { method: "PUT", data: { slabs } });

export const fetchTargetSetup = () => apiFetch<{ month: string; people: SetupPerson[] }>(`${BASE}/setup`);
export const saveTarget = (userId: number, data: { from: string; salary: number; multiplier: number }) => apiFetch<{ target: number }>(`${BASE}/setup/${userId}`, { method: "PUT", data });
export const removeTarget = (id: number) => apiFetch(`${BASE}/setup/entries/${id}`, { method: "DELETE" });
export const previewPast = (file: File) =>
  apiFetch<{ rows: PastPreviewRow[]; people: { id: number; name: string }[] }>(`${BASE}/past/preview`, { method: "POST", data: file, headers: { "Content-Type": "application/octet-stream" } });
export const savePast = (rows: PastRow[]) => apiFetch<{ saved: number }>(`${BASE}/past`, { method: "POST", data: { rows } });
