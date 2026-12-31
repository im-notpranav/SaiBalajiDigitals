import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { apiFetch } from "@/api/client";
import { NameText } from "./NameText";

/**
 * The full client name is shown only in Quotations and to Accounts (owner, 2026-12-25); every
 * other page shows the short name, without the full one even on hover. A client with no short
 * name keeps its full one; the Master Library lists those. Orders store the full name, so the
 * short one is looked up.
 */
const clientNames = {
  queryKey: ["client-short-names"],
  queryFn: () => apiFetch<{ names: Record<string, string>; line_po?: string[] }>("/clients/short-names"),
  staleTime: 10 * 60_000,
  retry: false,
};
export function useClientShortNames() {
  return useQuery({ ...clientNames, select: (d) => d.names });
}

/** Whether this client's orders take a PO on each line item (ticked in the Master Library). */
export function useTakesLinePo(name: string | null | undefined): boolean {
  const { data } = useQuery({ ...clientNames, select: (d) => d.line_po });
  return !!data?.includes((name ?? "").trim().toLowerCase());
}

/** Pages that show clients in full: the accountant's own, and quotations. */
const FULL_NAME_PAGES = /^\/accountant\/|\/quotations(\/|$)/;

/** What to call a client on this page: the short name, or the full one where that is shown. */
export function useShortClient() {
  const { data } = useClientShortNames();
  const inFull = useRouterState({ select: (s) => FULL_NAME_PAGES.test(s.location.pathname) });
  /** `person`: who a cash customer's order is for, shown in place of "Cash Customer" (owner, 2026-12-29). */
  return (name: string | null | undefined, person?: string | null) => {
    if (person?.trim()) return person.trim();
    const full = (name ?? "").trim();
    return (!inFull && full && data?.[full.toLowerCase()]) || full;
  };
}

/** A client's name as this page shows it. */
export function ClientName({ name, person, className }: { name: string | null | undefined; person?: string | null; className?: string }) {
  const short = useShortClient();
  return <NameText className={className}>{short(name, person)}</NameText>;
}
