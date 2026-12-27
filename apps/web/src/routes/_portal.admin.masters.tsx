import { createFileRoute } from "@tanstack/react-router";
import { MastersPage } from "@/components/allocation/MastersPage";
import { MASTERS_TABS, type MastersTab } from "@/components/allocation/masters-tabs";
import { MovedToLibrary } from "@/components/master-library/MovedToLibrary";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/masters")({
  head: () => ({ meta: [{ title: "Allocation Masters — SBD CRM" }] }),
  validateSearch: (s: Record<string, unknown>): { tab?: MastersTab } => ({ tab: MASTERS_TABS.find((t) => t === s.tab) }),
  component: Page,
});

/** The Production Manager's lists. The Admin has them in Master Library (owner, 2026-12-27). */
function Page() {
  const { tab = "csm-codes" } = Route.useSearch();
  const navigate = Route.useNavigate();
  if (useAuth().user?.role === "ADMIN") return <MovedToLibrary tab={tab === "areas" ? "locations" : tab} />;
  return <MastersPage tab={tab} onTab={(t) => navigate({ search: { tab: t }, replace: true })} />;
}
