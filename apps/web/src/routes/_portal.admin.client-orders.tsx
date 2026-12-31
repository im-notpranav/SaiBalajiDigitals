import { createFileRoute } from "@tanstack/react-router";
import { ClientOrdersPage, type ClientOrdersSearch } from "@/components/reports/ClientOrders";

export const Route = createFileRoute("/_portal/admin/client-orders")({
  head: () => ({ meta: [{ title: "Client Orders — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): ClientOrdersSearch => ({
    who: typeof s.who === "string" && /^([co]\d+|n:.+)$/.test(s.who) ? s.who : undefined,
    view: s.view === "detailed" ? "detailed" : undefined,
  }),
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <ClientOrdersPage search={search} onSearch={(next) => navigate({ search: next })} />;
}
