import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { OperatorOrders } from "@/components/production/OperatorOrders";

export const Route = createFileRoute("/_portal/production/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: OperatorCompleted,
});

function OperatorCompleted() {
  return (
    <>
      <PageHeader title="Completed" description="Orders with lines you have finished. Open one to see them, or to reopen a line." crumbs={[{ label: "Production", to: "/production/dashboard" }, { label: "Completed" }]} />
      <OperatorOrders search={Route.useSearch()} completed />
    </>
  );
}
