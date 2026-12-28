import { createFileRoute } from "@tanstack/react-router";
import { ClientTicketPage } from "@/components/client-requests/ClientTickets";

export const Route = createFileRoute("/_portal/client/complaints_/$id")({
  head: () => ({ meta: [{ title: "Complaint — SBD BMS" }] }),
  component: TicketPage,
});

function TicketPage() {
  const { id } = Route.useParams();
  return <ClientTicketPage key={id} type="complaint" id={Number(id)} />;
}
