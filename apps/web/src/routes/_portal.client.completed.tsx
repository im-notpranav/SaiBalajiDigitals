import { createFileRoute } from "@tanstack/react-router";
import { ClientOrdersList } from "@/components/client-portal/ClientOrders";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/client/completed")({
  head: () => ({ meta: [{ title: "Completed Orders — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="Completed Orders" description="Orders installed at every store. Unpaid bills are under Payments." />
      <ClientOrdersList only="done" />
    </>
  ),
});
