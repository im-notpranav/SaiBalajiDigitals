import { createFileRoute } from "@tanstack/react-router";
import { OfficeTicketsPage } from "@/components/client-requests/OfficeTickets";

export const Route = createFileRoute("/_portal/employee/client-requests")({
  head: () => ({ meta: [{ title: "Client Requests — SBD CRM" }] }),
  component: () => <OfficeTicketsPage base="/employee/client-requests" />,
});
