import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/api/client";

/**
 * Every list shows the client's short name, for every role (owner, 2026-12-22, replacing the
 * 2026-12-20 rule that kept full names for Accounts). Bills and quotation documents still print
 * the full name. Orders store the full name, so the short one is looked up.
 */
export function useClientShortNames() {
  return useQuery({
    queryKey: ["client-short-names"],
    queryFn: async () => (await apiFetch<{ names: Record<string, string> }>("/clients/short-names")).names,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/** The short name for a full client name, or the full name when it has none. */
export function useShortClient() {
  const { data } = useClientShortNames();
  return (name: string | null | undefined) => {
    const full = (name ?? "").trim();
    return (full && data?.[full.toLowerCase()]) || full;
  };
}

/** A client's short name, with the full name on hover. */
export function ClientName({ name, className }: { name: string | null | undefined; className?: string }) {
  const short = useShortClient();
  const full = (name ?? "").trim();
  const shown = short(full);
  return (
    <span className={className} title={shown !== full ? full : undefined}>
      {shown}
    </span>
  );
}
