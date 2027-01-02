import type { OrderItemPart } from "@sb-oms/shared-types";
import { apiFetch } from "./client";

export interface Machine {
  id: number;
  /** For head office, another branch's machine carries its code: "Epson (VJA)". */
  name: string;
  branch_id: number | null;
  is_active: boolean;
  sort_order: number;
  /** Its line items are material given from stock, hidden from CSMs. */
  is_outward?: boolean;
  operator_count?: number;
  media_count?: number;
}

/** One order line as the operator's queue and the board show it. */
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
  flag_reason: string | null;
  /** On a line made again: why. */
  redo_reason: string | null;
  production_completed: boolean;
  orderStore: { s_no: number; store_name: string; location: string } | null;
  order: { id: number; order_no: string; branch_id?: number | null; client_name: string; date: string; created_by: number | null; creator_name: string; design_path: string | null };
  assignments: { user_id: number; completed: boolean; assigned_at: string; user: { id: number; name: string } }[];
  /** Every machine when the line is on more than one; empty for one machine. */
  parts: OrderItemPart[];
}

/** A line of the operator's list. One on several of their machines comes once for each. */
export interface MyLine extends MachineLine {
  machine: { id: number; name: string } | null;
  /** Its age runs from here: the order's date, or when a line made again was asked for. */
  since: string;
  given_at: string | null;
  urgent: boolean;
  warranty: boolean;
}

export interface MachineSetup {
  machines: Machine[];
  media: { id: number; name: string; is_active: boolean; default_machine_ids: number[] }[];
  operators: { id: number; name: string; username: string; is_active: boolean; branch_id: number | null; machine_ids: number[] }[];
}

export interface MachineBoardData {
  machines: Machine[];
  operators: { id: number; name: string; machine_ids: number[] }[];
  lines: MachineLine[];
  completed_today: number;
}

export const fetchMachines = () => apiFetch<{ machines: Machine[] }>("/machines");
export const fetchMachineSetup = () => apiFetch<MachineSetup>("/machines/setup");
export const createMachine = (data: { name: string; branch_id?: number }) => apiFetch<{ machine: Machine }>("/machines", { method: "POST", data });
/** The machines work of a branch may go to. An order without one takes any. */
export const machinesOfBranch = (machines: Machine[], branch: number | null | undefined) =>
  branch == null ? machines : machines.filter((m) => m.branch_id === branch);
export const updateMachine = (id: number, data: { name?: string; is_active?: boolean; sort_order?: number; is_outward?: boolean }) =>
  apiFetch<{ machine: Machine }>(`/machines/${id}`, { method: "PATCH", data });
export const setMediaMachines = (mediaId: number, machine_ids: number[]) =>
  apiFetch(`/machines/media/${mediaId}`, { method: "PUT", data: { machine_ids } });
export const setOperatorMachines = (userId: number, machine_ids: number[]) =>
  apiFetch(`/machines/operators/${userId}`, { method: "PUT", data: { machine_ids } });

/** Everything this operator can complete now, on their machines or given to them: urgent first, then the oldest. */
export const fetchMyQueue = () => apiFetch<{ machines: Machine[]; lines: MyLine[] }>("/production/my-queue");
/** Marks many of this operator's lines complete at once, 200 at most. */
export const completeMyLines = (lines: { id: number; machine_id: number | null }[]) =>
  apiFetch<{ completed: number; skipped: number }>("/production/lines/complete-many", { method: "POST", data: { lines } });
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
