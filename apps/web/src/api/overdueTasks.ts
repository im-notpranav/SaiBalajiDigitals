import type { StageKey } from "@/lib/order-stage";
import { apiFetch } from "./client";

/** An open order past the overdue limit, and what the Production Manager needs to move it on. */
export interface OverdueTask {
  id: number;
  branch_id: number | null;
  order_no: string;
  client_name: string;
  csm: string;
  date: string;
  days: number;
  stage: Exclude<StageKey, "completed">;
  stage_since: string | null;
  locations: string;
  stores_total: number;
  /** Stores still to be installed. */
  stores_open: { id: number; s_no: number; store_name: string; location: string }[];
  lines_total: number;
  lines_to_make: number;
  /** Of those, the ones on hold with the admin. */
  lines_flagged: number;
  lines_no_machine: { id: number; label: string }[];
  open_jobs: number;
}

export const fetchOverdueTasks = () => apiFetch<{ after_days: number; orders: OverdueTask[] }>("/overdue-tasks");
export const fetchOverdueTaskCount = () => apiFetch<{ count: number }>("/overdue-tasks/count");
export const remindOverdueTask = (id: number, message: string) =>
  apiFetch<{ told: string[] }>(`/overdue-tasks/${id}/remind`, { method: "POST", data: { message: message || null } });
