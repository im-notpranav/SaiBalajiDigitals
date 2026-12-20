import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/api/client";
import { useAuth } from "@/lib/auth-store";

/**
 * Client names by role (owner, 2026-12-20): operations screens (orders, production, machines,
 * allocation, field jobs, recce) show the client's short name; billing, accounts and
 * quotations keep the full name. Orders store the full name, so the short one is looked up.
 */
export function useClientShortNames() {
  return useQuery({
    queryKey: ["client-short-names"],
    queryFn: async () => (await apiFetch<{ names: Record<string, string> }>("/clients/short-names")).names,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/** The short name for a full client name, or the full name when it has none. The accountant
 *  always sees the full name, the one on the bill. */
export function useShortClient() {
  const { user } = useAuth();
  const accounts = user?.role === "ACCOUNTS";
  const { data } = useClientShortNames();
  return (name: string | null | undefined) => {
    const full = (name ?? "").trim();
    if (accounts) return full;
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
