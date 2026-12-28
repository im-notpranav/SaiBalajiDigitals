import { createFileRoute } from "@tanstack/react-router";
import { OfficeTicketPage } from "@/components/client-requests/OfficeTickets";

export const Route = createFileRoute("/_portal/admin/complaints_/$id")({
  head: () => ({ meta: [{ title: "Client Complaint — SBD BMS" }] }),
  component: TicketPage,
});

function TicketPage() {
  const { id } = Route.useParams();
  return <OfficeTicketPage key={id} base="/admin/complaints" id={Number(id)} />;
}
