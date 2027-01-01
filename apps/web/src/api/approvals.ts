import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { MasterEntry, MasterEntryInput, MasterKind } from "./masterLibrary";
import { KIND_PATH } from "./masterLibrary";
import type { UserRole } from "@/lib/auth-store";

/**
 * Requests decided by the Operations Head and anyone given a kind in Master Library > Permission
 * (owner, 2026-12-27). The Admin keeps their own screens.
 */
export type ApprovalSource =
  | "change" | "adjustment" | "line_remark" | "name" | "rate_card"
  | "payment" | "order_block" | "client_access" | "close_short" | "lump_sum" | "low_rate"
  | "credit_note" | "csm_day" | "csm_leave";

export interface ApprovalRow {
  source: ApprovalSource;
  id: number;
  kind: string;
  label: string;
  title: string;
  order: { id: number; order_no: string; client_name: string } | null;
  client: string | null;
  requester: { id: number; name: string } | null;
  created_at: string;
  summary: string;
  reason: string;
  amount: number | null;
  /** Asked by, or for, this person: someone else must decide it. */
  mine: boolean;
  /** A name request, a rate card, or a payment's files, by source. */
  data: unknown;
}

export interface PaymentData {
  category: string | null;
  files: { id: number; kind: string; name: string; mime: string; url: string }[];
}

/** A CSM's leave: who is away, and whether the approver has to say who covers the work. */
export interface LeaveData {
  user_id: number;
  cover_id: number | null;
  from: string;
  to: string;
  needs_cover: boolean;
}

export const approvalKeys = {
  mine: ["approvals", "mine"] as const,
  queue: ["approvals", "queue"] as const,
  permissions: ["approvals", "permissions"] as const,
};

/** The kinds this person may approve, with how many wait. The Admin and clients have none here. */
export const useMyApprovals = (role?: UserRole) =>
  useQuery({
    queryKey: approvalKeys.mine,
    queryFn: () => apiFetch<{ kinds: { key: string; label: string; count: number }[]; total: number }>("/approvals/mine"),
    enabled: !!role && role !== "ADMIN" && role !== "CLIENT",
    refetchInterval: 60_000,
  });

export const fetchApprovalQueue = () =>
  apiFetch<{ kinds: { key: string; label: string }[]; sees_money: boolean; requests: ApprovalRow[] }>("/approvals/queue");

export const fetchStoredNames = (kind: MasterKind) => apiFetch<{ entries: MasterEntry[] }>(`/approvals/names/${KIND_PATH[kind]}`);

type Decision = { ok: true; existed?: boolean; name?: string; approved?: number; left_out?: number };
export type DecisionBody = MasterEntryInput & {
  note?: string | null;
  amount?: number;
  leave_out?: number[];
  rates?: { id: number; rate: number }[];
  cover_id?: number;
};
/** A send back is a refusal with `send_back`: the note says what to correct. */
export const decideApproval = (source: ApprovalSource, id: number, action: "approve" | "reject" | "back", data: DecisionBody = {}) =>
  apiFetch<Decision>(`/approvals/${source}/${id}/${action === "approve" ? "approve" : "reject"}`, { method: "POST", data: action === "back" ? { ...data, send_back: true } : data });

/** A payment's bill, opened in a new tab. The tab opens first, so a pop-up blocker lets it through. */
export async function openApprovalFile(url: string) {
  const tab = window.open("", "_blank");
  try {
    const href = URL.createObjectURL(await apiFetch<Blob>(url, { responseType: "blob" }));
    if (tab) tab.location.href = href;
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}

/* ------------------------------------------------------------ the Permission menu */

export interface PermissionKind {
  key: string;
  label: string;
  hint: string;
  /** The Operations Head has it without being given it. */
  head: boolean;
  money: boolean;
}
export type KindState = Record<string, { allowed: boolean; by_default: boolean; blocked: string | null }>;
export interface PermissionPerson {
  id: number;
  name: string;
  role: UserRole;
  roles: UserRole[];
  kinds: KindState;
}
export const fetchPermissions = () => apiFetch<{ kinds: PermissionKind[]; people: PermissionPerson[] }>("/approvals/permissions");
export const savePermission = (user_id: number, kinds: string[], allowed: boolean) =>
  apiFetch<{ user_id: number; kinds: KindState }>("/approvals/permissions", { method: "PUT", data: { user_id, kinds, allowed } });

/** Whether the Admins are also told of requests the Operations Head can decide. */
export const fetchApprovalAlerts = () => apiFetch<{ admin_approval_alerts: boolean }>("/admin/approval-alerts");
export const saveApprovalAlerts = (admin_approval_alerts: boolean) =>
  apiFetch<{ admin_approval_alerts: boolean }>("/admin/approval-alerts", { method: "PUT", data: { admin_approval_alerts } });
