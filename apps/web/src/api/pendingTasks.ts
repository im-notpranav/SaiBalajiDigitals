import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/query-client";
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

const COUNT_KEY = ["pending-tasks", "count"] as const;

/** The number beside Pending Tasks in the menu. */
export const usePendingCount = (enabled: boolean) =>
  useQuery({
    queryKey: COUNT_KEY,
    queryFn: () => apiFetch<{ count: number }>("/pending-tasks/count"),
    enabled,
    refetchInterval: 60_000,
  });

export const usePendingTasks = () =>
  useQuery({
    queryKey: ["pending-tasks", "list"],
    queryFn: async () => {
      const all = await apiFetch<{ groups: PendingGroup[]; total: number }>("/pending-tasks");
      // The menu says the same number as the open page.
      queryClient.setQueryData(COUNT_KEY, { count: all.total });
      return all;
    },
    staleTime: 0,
    refetchInterval: 60_000,
  });
