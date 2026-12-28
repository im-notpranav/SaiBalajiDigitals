import { createFileRoute } from "@tanstack/react-router";
import { OfficeTicketsPage } from "@/components/client-requests/OfficeTickets";

export const Route = createFileRoute("/_portal/admin/client-requests")({
  head: () => ({ meta: [{ title: "Client Requests — SBD BMS" }] }),
  component: () => <OfficeTicketsPage base="/admin/client-requests" />,
});
