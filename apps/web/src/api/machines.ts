import type { OrderItemPart } from "@sb-oms/shared-types";
import { apiFetch } from "./client";

export interface Machine {
  id: number;
  name: string;
  is_active: boolean;
  sort_order: number;
  operator_count?: number;
  media_count?: number;
}

/** One order line as the machine queue and the board show it. */
export interface MachineLine {
  id: number;
  s_no: number;
  media: string;
  width_inches: number;
  height_inches: number;
  qty: number;
  total_sft: number;
  machine_id: number | null;
  machine_assigned_at: string | null;
  started_at: string | null;
  started_by: number | null;
  returned_reason: string | null;
  returned_at: string | null;
  is_flagged: boolean;
  production_completed: boolean;
  orderStore: { s_no: number; store_name: string; location: string } | null;
  order: { id: number; order_no: string; client_name: string; date: string; created_by: number | null; creator_name: string; design_path: string | null };
  assignments: { user_id: number; completed: boolean; assigned_at: string; user: { id: number; name: string } }[];
  /** Every machine when the line is on more than one; empty for one machine. */
  parts: OrderItemPart[];
}

export interface MachineSetup {
  machines: Machine[];
  media: { id: number; name: string; is_active: boolean; default_machine_ids: number[] }[];
  operators: { id: number; name: string; username: string; is_active: boolean; machine_ids: number[] }[];
}

export interface MachineBoardData {
  machines: Machine[];
  operators: { id: number; name: string; machine_ids: number[] }[];
  lines: MachineLine[];
  completed_today: number;
}

export const fetchMachines = () => apiFetch<{ machines: Machine[] }>("/machines");
export const fetchMachineSetup = () => apiFetch<MachineSetup>("/machines/setup");
export const createMachine = (name: string) => apiFetch<{ machine: Machine }>("/machines", { method: "POST", data: { name } });
export const updateMachine = (id: number, data: { name?: string; is_active?: boolean; sort_order?: number }) =>
  apiFetch<{ machine: Machine }>(`/machines/${id}`, { method: "PATCH", data });
export const setMediaMachines = (mediaId: number, machine_ids: number[]) =>
  apiFetch(`/machines/media/${mediaId}`, { method: "PUT", data: { machine_ids } });
export const setOperatorMachines = (userId: number, machine_ids: number[]) =>
  apiFetch(`/machines/operators/${userId}`, { method: "PUT", data: { machine_ids } });

export const fetchMyMachineQueue = () => apiFetch<{ machines: Machine[]; lines: MachineLine[] }>("/production/machine-queue");
/** `machine_id` says which machine's part, on a line that is on several. */
export const startLine = (id: number, machine_id?: number) =>
  apiFetch<{ ok: true; taken: boolean }>(`/production/lines/${id}/start`, { method: "POST", data: { machine_id } });
/** Takes many waiting lines at once, 200 at most; `failed` lists those someone else got first. */
export const startLines = (lines: { id: number; machine_id: number | null }[]) =>
  apiFetch<{ taken: number; failed: { id: number; machine_id: number | null; message: string }[] }>("/production/lines/start-many", { method: "POST", data: { lines } });
/** Marks this operator's own work complete on many lines at once, 200 at most. */
export const completeMyLines = (item_ids: number[]) =>
  apiFetch<{ completed: number; skipped: number }>("/production/lines/complete-many", { method: "POST", data: { item_ids } });
export const rejectLine = (id: number, reason: string, machine_id?: number) =>
  apiFetch<{ ok: true }>(`/production/lines/${id}/reject`, { method: "POST", data: { reason, machine_id } });
export const fetchMachineBoard = () => apiFetch<MachineBoardData>("/production/board");
export const changeLineMachines = (id: number, machine_ids: number[]) =>
  apiFetch<{ line: MachineLine }>(`/production/lines/${id}/machine`, { method: "PATCH", data: { machine_ids } });

/** Whole days since the order date: the line's age on the floor. */
export const ageDays = (date: string) => Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 86_400_000));
/** Past the turnaround limit: older than 5 days since the order date. */
export const LATE_AFTER_DAYS = 5;
/** 0–5 days green, 6–10 orange, 11+ red. */
export const ageTone = (days: number) =>
  days <= 5
    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
    : days <= 10
      ? "bg-orange-500/15 text-orange-700 dark:text-orange-300"
      : "bg-red-500/15 text-red-700 dark:text-red-300";
export const lineSize = (l: Pick<MachineLine, "width_inches" | "height_inches" | "qty">) =>
  `${Number(l.width_inches) ? `${Number(l.width_inches)} × ${Number(l.height_inches)}` : "Per piece"} × ${Number(l.qty)}`;
