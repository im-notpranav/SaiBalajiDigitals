import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { CompletedOrders } from "@/components/orders/CompletedOrders";
import { parseOrdersSearch } from "@/components/orders/orders-search";

export const Route = createFileRoute("/_portal/designer/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: DesignerCompleted,
});

function DesignerCompleted() {
  return (
    <>
      <PageHeader title="Completed" description="Orders whose design files have a location. Open one to change it." crumbs={[{ label: "Designer", to: "/designer/dashboard" }, { label: "Completed" }]} />
      <CompletedOrders search={Route.useSearch()} showAmount={false} rowLink={(o) => ({ to: "/designer/orders/$id", params: { id: String(o.id) } })} />
    </>
  );
}
