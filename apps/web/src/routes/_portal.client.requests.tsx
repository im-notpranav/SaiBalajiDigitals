import { createFileRoute } from "@tanstack/react-router";
import { ClientTicketsPage } from "@/components/client-requests/ClientTickets";

export const Route = createFileRoute("/_portal/client/requests")({
  head: () => ({ meta: [{ title: "Requests — SBD BMS" }] }),
  component: () => <ClientTicketsPage type="request" />,
});
