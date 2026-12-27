import { createFileRoute } from "@tanstack/react-router";
import { OfficeTicketPage } from "@/components/client-requests/OfficeTickets";

export const Route = createFileRoute("/_portal/employee/client-requests_/$id")({
  head: () => ({ meta: [{ title: "Client Request — SBD CRM" }] }),
  component: TicketPage,
});

function TicketPage() {
  const { id } = Route.useParams();
  return <OfficeTicketPage key={id} base="/employee/client-requests" id={Number(id)} />;
}
