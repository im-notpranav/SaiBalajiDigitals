import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";

/** What waits on this person (owner, 2026-12-29), worked out from the work itself. */
export interface PendingTask {
  id: string;
  title: string;
  client?: string | null;
  detail?: string | null;
  since: string | null;
  /** In the form notifications use; without one, or `to`, the group's own page opens. */
  link?: string;
  to?: string;
}
export interface PendingGroup {
  key: string;
  label: string;
  /** What to do about them, in a sentence. */
  todo: string;
  /** The page that holds them all. */
  to: string;
  count: number;
  /** The oldest of them. */
  tasks: PendingTask[];
}

export const usePendingTasks = () =>
  useQuery({
    queryKey: ["pending-tasks", "list"],
    queryFn: () => apiFetch<{ groups: PendingGroup[]; total: number }>("/pending-tasks"),
    staleTime: 0,
    refetchInterval: 60_000,
  });
