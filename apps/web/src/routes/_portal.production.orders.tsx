import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { OperatorOrders } from "@/components/production/OperatorOrders";

export const Route = createFileRoute("/_portal/production/orders")({
  head: () => ({ meta: [{ title: "My Orders — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: MyOrders,
});

function MyOrders() {
  return (
    <>
      <PageHeader title="My Orders" description="Orders with work left for you. Finished ones are under Completed." crumbs={[{ label: "Production", to: "/production/dashboard" }, { label: "My Orders" }]} />
      <OperatorOrders search={Route.useSearch()} />
    </>
  );
}
