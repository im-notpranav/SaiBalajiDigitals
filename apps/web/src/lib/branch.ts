import { useSyncExternalStore } from "react";
import { queryClient } from "./query-client";
import { useAuth, type BranchRef } from "./auth-store";

/**
 * The branch head office is looking at, picked in the top bar beside the financial year (owner,
 * 2026-12-29). The API gets it as `X-Branch: 2` and narrows every list, count, report and Excel
 * file to that branch. One order or request opened by itself is never narrowed.
 *
 * Like the year, the pick lives in this tab only and goes back to all branches at sign-in and
 * sign-out. Branch staff have no pick: the API holds them to their own branch.
 */

const KEY = "sbd-branch";

function readPick(): number | null {
  try {
    const n = Number(sessionStorage.getItem(KEY));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

let picked: number | null = typeof window === "undefined" ? null : readPick();
const listeners = new Set<() => void>();

function keep(id: number | null) {
  picked = id;
  try {
    if (id == null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, String(id));
  } catch {
    // Private mode: the pick lasts until the page reloads.
  }
  listeners.forEach((l) => l());
}

/** Looks at one branch, or at all of them with null. Everything cached was for the old pick, so it loads again. */
export function setPickedBranch(id: number | null) {
  if (id === picked) return;
  keep(id);
  void queryClient.resetQueries({ predicate: (q) => q.queryKey[0] !== "auth" });
}

/** Back to all branches without touching the cache: for sign-in and sign-out, which clear it anyway. */
export const forgetPickedBranch = () => keep(null);

/** The X-Branch header, or null when all branches are shown or this person has no picker. */
export function branchHeader(): string | null {
  const me = queryClient.getQueryData<{ branches?: BranchRef[] } | null>(["auth", "me"]);
  return picked != null && me?.branches?.some((b) => b.id === picked) ? String(picked) : null;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const pickNow = () => picked;

/** The branches this person may look at one by one (none: no picker), and the one picked. */
export function useBranchPick(): { branches: BranchRef[]; branch: BranchRef | null } {
  const branches = useAuth().user?.branches ?? [];
  const id = useSyncExternalStore(subscribe, pickNow, pickNow);
  return { branches, branch: branches.find((b) => b.id === id) ?? null };
}
