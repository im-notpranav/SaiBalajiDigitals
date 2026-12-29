import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { UserRole } from "@/lib/auth-store";

/** Every kind of request in one list (owner, 2026-12-29): a person's own, and what was decided. */
export type LogStatus = "WAITING" | "APPROVED" | "REJECTED" | "RETURNED" | "CANCELLED";

export interface LogRow {
  key: string;
  kind: string;
  label: string;
  title: string;
  client: string | null;
  order: { id: number; order_no: string } | null;
  asked_by: { id: number; name: string } | null;
  asked_at: string | null;
  status: LogStatus;
  decided_by: { id: number; name: string; role: UserRole } | null;
  decided_at: string | null;
  note: string | null;
  detail: string | null;
  amount: number | null;
  /** In the form notifications use. */
  link: string | null;
}

export interface LogKind {
  key: string;
  label: string;
}

const query = (params: object) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v));
  return q.toString();
};

export interface MyRequestsFilter {
  page: number;
  status?: LogStatus;
  kind?: string;
}
export const useMyRequests = (filter: MyRequestsFilter) =>
  useQuery({
    queryKey: ["my-requests", filter],
    queryFn: () => apiFetch<{ rows: LogRow[]; more: boolean; kinds: LogKind[] }>(`/my-requests?${query(filter)}`),
    placeholderData: keepPreviousData,
  });

export interface HistoryFilter {
  page: number;
  q?: string;
  kind?: string;
  status?: LogStatus;
  person?: string;
  from?: string;
  to?: string;
}
export const useApprovalHistory = (filter: HistoryFilter) =>
  useQuery({
    queryKey: ["approvals-history", filter],
    queryFn: ({ signal }) => apiFetch<{ rows: LogRow[]; more: boolean }>(`/approvals-history?${query(filter)}`, { signal }),
    placeholderData: keepPreviousData,
  });
export const useHistoryFilters = () =>
  useQuery({
    queryKey: ["approvals-history", "filters"],
    queryFn: () => apiFetch<{ kinds: LogKind[]; people: { id: number; name: string; role: UserRole; is_active: boolean }[] }>("/approvals-history/filters"),
    staleTime: 5 * 60_000,
  });
