import { createFileRoute } from "@tanstack/react-router";
import { OfficeTicketsPage } from "@/components/client-requests/OfficeTickets";

export const Route = createFileRoute("/_portal/admin/complaints")({
  head: () => ({ meta: [{ title: "Client Complaints — SBD CRM" }] }),
  component: () => <OfficeTicketsPage base="/admin/complaints" />,
});
