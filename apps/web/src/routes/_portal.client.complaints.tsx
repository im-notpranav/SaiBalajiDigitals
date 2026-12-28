import { createFileRoute } from "@tanstack/react-router";
import { ClientTicketsPage } from "@/components/client-requests/ClientTickets";

export const Route = createFileRoute("/_portal/client/complaints")({
  head: () => ({ meta: [{ title: "Complaints — SBD BMS" }] }),
  component: () => <ClientTicketsPage type="complaint" />,
});
