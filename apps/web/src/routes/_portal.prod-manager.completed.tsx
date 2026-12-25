import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { CompletedOrders } from "@/components/orders/CompletedOrders";
import { parseOrdersSearch } from "@/components/orders/orders-search";

export const Route = createFileRoute("/_portal/prod-manager/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: ExecutiveCompleted,
});

function ExecutiveCompleted() {
  return (
    <>
      <PageHeader title="Completed" description="Orders with every line produced." crumbs={[{ label: "Production Executive", to: "/prod-manager/dashboard" }, { label: "Completed" }]} />
      <CompletedOrders search={Route.useSearch()} showAmount={false} rowLink={(o) => ({ to: "/prod-manager/assign", params: {}, search: { order: o.id } })} />
    </>
  );
}
