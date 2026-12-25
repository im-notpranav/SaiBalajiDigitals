import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { CompletedOrders } from "@/components/orders/CompletedOrders";
import { parseOrdersSearch } from "@/components/orders/orders-search";

export const Route = createFileRoute("/_portal/accountant/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: AccountantCompleted,
});

function AccountantCompleted() {
  return (
    <>
      <PageHeader title="Completed" description="Orders the client has paid in full, and orders closed." crumbs={[{ label: "Accountant" }, { label: "Completed" }]} />
      <CompletedOrders search={Route.useSearch()} canExport rowLink={(o) => ({ to: "/accountant/billing/$id", params: { id: String(o.id) } })} />
    </>
  );
}
