import { apiFetch } from "./client";
import type { OverdueBill } from "./billing";
import type { AuditLogEntry } from "@sb-oms/shared-types";

export interface AdminDashboardData {
  pendingAmount: number;
  revenueTrend: { date: string; revenue: number }[];
  statusBreakdown: { name: string; count: number }[];
  performanceLeaderboard: { name: string; ordersCompleted: number; revenueGenerated: number }[];
  /** Average working days from creation to closure; null when no order has closed. */
  avg_cycle_days: number | null;
}

export async function fetchAdminDashboard() {
  return apiFetch<AdminDashboardData>("/dashboard/admin");
}

/** The Operations Head's overview (change list 2026-12-12 C4). */
export interface OpsHeadOverview {
  pipeline: { status: string; label: string; count: number }[];
  field_today: { date: string; jobs: { status: string; count: number }[]; people_out: number; on_leave: number };
  /** What waits on each team, with the oldest item's date (ISO), or null when nothing waits. */
  queues: { who: string; items: { key: string; label: string; count: number; to: string; oldest: string | null }[] }[];
  money: { billed_month: number; collected_month: number; overdue_count: number; overdue_total: number; overdue_clients: number };
}

export async function fetchOpsHeadOverview() {
  return apiFetch<OpsHeadOverview>("/dashboard/ops-head");
}

export async function fetchAuditLog(page = 1, limit = 50) {
  return apiFetch<{
    logs: AuditLogEntry[];
    pagination: { page: number; limit: number; total: number };
  }>(`/admin/audit-log?page=${page}&limit=${limit}`);
}

export async function fetchLossReport(params?: { from?: string; to?: string }) {
  const qs = new URLSearchParams();
  if (params?.from) qs.set("from", params.from);
  if (params?.to) qs.set("to", params.to);
  const q = qs.toString();
  return apiFetch<any>(`/admin/loss-report${q ? `?${q}` : ""}`);
}

export interface CsmStageSummary {
  count: number;
  amount: number;
  qty: number;
}

export interface CsmStageOrder {
  id: number;
  order_no: string;
  csm_id?: number | null;
  csm_name?: string;
  client_name: string;
  store_name: string;
  store_count?: number;
  status: string;
  total_amount: number;
  total_qty: number;
  days_in_stage: number;
  stage_since: string;
  /** In the payment stage only: what is billed and not paid yet, tax included. Work not billed is not in it. */
  due?: number;
  /** In the payment stage only: the numbers of its bills. */
  bills?: string[];
  /** In the payment stage only: who a cash order is for. */
  person?: { name: string; phone: string } | null;
}

export interface CsmCompletedOrder {
  id: number;
  order_no: string;
  csm_id?: number | null;
  csm_name?: string;
  client_name: string;
  store_name: string;
  store_count?: number;
  total_amount: number;
  total_qty: number;
  production_days: number | null;
  installation_days: number | null;
  billing_days: number | null;
  payment_days: number | null;
  total_days: number;
}

export interface CsmDashboardData {
  /** Cancelled orders are in `total_orders` alone: their amount and pieces count nowhere. */
  summary: { total_orders: number; cancelled_orders: number; total_amount: number; total_qty: number };
  stages: Record<string, CsmStageSummary>;
  stage_orders: {
    /** Active orders nobody has been given any production work on yet. */
    unassigned?: CsmStageOrder[];
    production: CsmStageOrder[];
    installation: CsmStageOrder[];
    billing: CsmStageOrder[];
    payment: CsmStageOrder[];
    completed: CsmCompletedOrder[];
  };
}

export async function fetchCsmDashboard(from?: string, to?: string) {
  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const q = qs.toString();
  return apiFetch<CsmDashboardData>(`/dashboard/csm${q ? `?${q}` : ""}`);
}

export interface ProdTeamStat {
  user_id: number;
  name: string;
  assigned_items: number;
  completed_items: number;
  pending_sft: number;
  completed_sft: number;
  completion_rate: number;
}

export interface ProdPendingItem {
  order_id: number;
  item_id: number;
  order_no: string;
  csm_id?: number | null;
  csm_name?: string;
  client_name: string;
  item_s_no: number;
  media: string;
  total_sft: number;
  is_flagged: boolean;
  assigned_to: Array<{ name: string; completed: boolean }>;
  /** The machine it waits on or is being made on, and since when. */
  machine: string | null;
  assigned_at: string;
  days_since_assigned: number;
}

export interface ProdManagerDashboardData {
  summary: {
    total_active_orders: number;
    total_sft_pending: number;
    total_sft_completed: number;
    total_items_pending: number;
    total_items_completed: number;
    total_items_unassigned: number;
    total_items_flagged: number;
  };
  team_stats: ProdTeamStat[];
  pending_items: ProdPendingItem[];
}

export async function fetchProdManagerDashboard() {
  return apiFetch<ProdManagerDashboardData>("/dashboard/prod-manager");
}

/* ─── Designer Dashboard ───────────────────────────────────────── */

export interface DesignerOrder {
  id: number;
  order_no: string;
  client_name: string;
  creator_name: string;
  created_by: number | null;
  date: string | null;
  design_path: string | null;
  design_set_at: string | null;
  designSetter: { id: number; name: string } | null;
  store_count: number;
  item_count: number;
}

export const fetchDesignerDashboard = () =>
  apiFetch<{
    summary: { missing: number; ready: number; set_today: number; set_this_month: number };
    waiting: DesignerOrder[];
    recent: DesignerOrder[];
  }>("/dashboard/designer");

/* ─── Accountant Dashboard ─────────────────────────────────────── */

/** An order on the accountant dashboard, with where its bills stand against its value. */
export interface AcctOrderRow {
  id: number;
  order_no: string;
  csm_id?: number | null;
  csm_name?: string;
  client_name: string;
  store_name: string;
  store_count?: number;
  status: string;
  /** The order's billable value. */
  total_amount: number;
  billed: number;
  received: number;
  left_to_bill: number;
}

/** Ready to bill: nothing billed yet. */
export interface AcctReadyItem extends AcctOrderRow {
  days_waiting: number;
  stage_since: string;
}

/** Short-billed: billed, but less than the order is worth. */
export interface AcctShortItem extends AcctOrderRow {
  last_billed_at: string | null;
  days_since_billed: number;
}

export interface AcctCollection {
  payment_id: number;
  method: string | null;
  order_id: number;
  order_no: string;
  client_name: string;
  amount: number;
  received_at: string;
  recorded_by: string | null;
}

/** The four things Accounts works from (role review D5, 2026-12-11), and the money picture (2026-12-22). */
export interface AccountantDashboardData {
  /** What clients owe on bills, by days past the due date. */
  ageing: { not_due: number; d30: number; d60: number; over60: number };
  collected: { today: number; month: number; last_month: number };
  /** Paid by the client with no bill to set it against yet. */
  advances: { id: number; order_no: string; client_name: string; csm_name: string; amount: number; paid_on: string }[];
  /** CSMs with installed orders whose bill they have not asked for. */
  not_requested: { csm_id: number; csm_name: string; count: number; oldest_days: number }[];
  bills_to_make: number;
  summary: {
    overdue_orders: number;
    advance_count: number;
    advance_amount: number;
    bills_to_make: number;
    ready_count: number;
    ready_amount: number;
    short_count: number;
    short_left: number;
    overdue_count: number;
    overdue_amount: number;
    today_count: number;
    today_amount: number;
  };
  ready_to_bill: AcctReadyItem[];
  short_billed: AcctShortItem[];
  overdue: OverdueBill[];
  today: AcctCollection[];
}

export async function fetchAccountantDashboard(from?: string, to?: string) {
  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const q = qs.toString();
  return apiFetch<AccountantDashboardData>(`/dashboard/accountant${q ? `?${q}` : ""}`);
}

export async function fetchOverdueReport(days = 5) {
  return apiFetch<{
    threshold: number;
    count: number;
    by_stage: Record<string, number>;
    orders: Array<{
      id: number;
      order_no: string;
      csm_id?: number | null;
      csm_name?: string;
      client_name: string;
      store_name: string;
      location: string;
      status: string;
      creator_name: string;
      stage: string;
      stage_since: string;
      days_in_stage: number;
      total_amount: number;
    }>;
  }>(`/admin/overdue?days=${days}`);
}
