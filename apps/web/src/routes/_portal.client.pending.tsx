import { createFileRoute } from "@tanstack/react-router";
import { ClientOrdersList } from "@/components/client-portal/ClientOrders";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/client/pending")({
  head: () => ({ meta: [{ title: "Pending Orders — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="Pending Orders" description="Orders being made or waiting to be installed." />
      <ClientOrdersList only="open" />
    </>
  ),
});
