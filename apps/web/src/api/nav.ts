import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { queryClient } from "@/lib/query-client";
import type { UserRole } from "@/lib/auth-store";

/** One person's own menu, in the role they act in (owner, 2026-12-29). All are page addresses. */
export interface NavPrefs {
  favourites: string[];
  /** The order they chose; empty for the usual one. */
  ordered: string[];
  /** Pages they open, the most used and recent first. */
  used: string[];
}

export const navKey = (role: UserRole) => ["nav", role] as const;

/**
 * Asked for once a visit. A later refresh keeps the first `used`, so "Most Used and Recent" never
 * moves under the person's finger; their own changes come in through `saveNav`.
 */
export const useNavPrefs = (role: UserRole) =>
  useQuery({
    queryKey: navKey(role),
    queryFn: async () => {
      const fresh = await apiFetch<NavPrefs>("/nav");
      const before = queryClient.getQueryData<NavPrefs>(navKey(role));
      return before ? { ...fresh, used: before.used } : fresh;
    },
    staleTime: Infinity,
    gcTime: Infinity,
  });

export async function saveNav(role: UserRole, prefs: Pick<NavPrefs, "favourites" | "ordered">) {
  const saved = await apiFetch<Pick<NavPrefs, "favourites" | "ordered">>("/nav", { method: "PUT", data: prefs });
  queryClient.setQueryData<NavPrefs>(navKey(role), (old) => ({ used: old?.used ?? [], ...saved }));
}

/** Counts one opening of a page. Nothing waits for it, and a failure is not worth a word. */
export const recordNavUse = (path: string) => void apiFetch("/nav/use", { method: "POST", data: { path } }).catch(() => {});
