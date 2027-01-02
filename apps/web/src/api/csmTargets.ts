import { apiFetch } from "./client";

/** CSM targets and incentive (owner, 2026-12-30). A salary comes to the Super Admin alone. */

export type IncentiveState = "NONE" | "OPEN" | "ELIGIBLE" | "NOT_ELIGIBLE" | "PAID";
/** What a target is counted in (owner, 2027-01-02): salary times, a typed amount, or a number of orders. */
export type TargetBasis = "SALARY" | "AMOUNT" | "ORDERS";
export interface TargetRow {
  key: string;
  user_id: number | null;
  name: string;
  branch: { id: number; name: string } | null;
  /** YYYY-MM */
  month: string;
  /** Null without a target, and for the months of the owner's file. */
  basis: TargetBasis | null;
  /** A target in orders, and the orders made towards it; null on the other two. */
  order_target: number | null;
  orders_done: number | null;
  /** The rupees the slabs work from, on every basis. */
  target: number | null;
  billed: number;
  credit: number;
  achieved: number;
  /** Of the orders when the target is in orders, of the billing otherwise. */
  percent: number | null;
  reached: boolean;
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
  basis: TargetBasis;
  order_target: number | null;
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
export interface TargetInput {
  from: string;
  salary: number;
  multiplier: number;
  basis: TargetBasis;
  target: number | null;
  order_target: number | null;
}
export const saveTarget = (userId: number, data: TargetInput) => apiFetch<{ target: number; order_target: number | null }>(`${BASE}/setup/${userId}`, { method: "PUT", data });
export const removeTarget = (id: number) => apiFetch(`${BASE}/setup/entries/${id}`, { method: "DELETE" });
export const previewPast = (file: File) =>
  apiFetch<{ rows: PastPreviewRow[]; people: { id: number; name: string }[] }>(`${BASE}/past/preview`, { method: "POST", data: file, headers: { "Content-Type": "application/octet-stream" } });
export const savePast = (rows: PastRow[]) => apiFetch<{ saved: number }>(`${BASE}/past`, { method: "POST", data: { rows } });
