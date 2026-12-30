import { createFileRoute } from "@tanstack/react-router";
import { ClientOrdersList } from "@/components/client-portal/ClientOrders";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/client/orders")({
  head: () => ({ meta: [{ title: "All Orders — SBD BMS" }] }),
  // ?open=30 comes from a notification about that order.
  validateSearch: (s: Record<string, unknown>): { open?: number } => {
    const open = Number(s.open);
    return { open: Number.isInteger(open) && open > 0 ? open : undefined };
  },
  component: ClientOrdersPage,
});

function ClientOrdersPage() {
  const { open } = Route.useSearch();
  return (
    <>
      <PageHeader title="All Orders" description="Every order you have placed. Open one to see its stores and lines." />
      <ClientOrdersList key={open} open={open} />
    </>
  );
}
