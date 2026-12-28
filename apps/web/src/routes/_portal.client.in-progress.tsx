import { createFileRoute } from "@tanstack/react-router";
import { ClientOrdersList } from "@/components/client-portal/ClientOrders";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/client/in-progress")({
  head: () => ({ meta: [{ title: "In Progress — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="In Progress" description="Orders being made or waiting to be installed." />
      <ClientOrdersList only="open" />
    </>
  ),
});
