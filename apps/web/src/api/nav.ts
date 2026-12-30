import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { queryClient } from "@/lib/query-client";
import type { UserRole } from "@/lib/auth-store";

/** One person's own menu, in the role they act in (owner, 2026-12-29). All are page addresses. */
export interface NavPrefs {
  favourites: string[];
  /** The order they chose; empty for the usual one. */
  ordered: string[];
}

export const navKey = (role: UserRole) => ["nav", role] as const;

/** Asked for once a visit; the person's own changes come in through `saveNav`. */
export const useNavPrefs = (role: UserRole) =>
  useQuery({
    queryKey: navKey(role),
    queryFn: () => apiFetch<NavPrefs>("/nav"),
    staleTime: Infinity,
    gcTime: Infinity,
  });

export async function saveNav(role: UserRole, prefs: NavPrefs) {
  const saved = await apiFetch<NavPrefs>("/nav", { method: "PUT", data: prefs });
  queryClient.setQueryData<NavPrefs>(navKey(role), saved);
}
