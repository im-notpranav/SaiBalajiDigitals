import { createFileRoute } from "@tanstack/react-router";
import { ClientTicketPage } from "@/components/client-requests/ClientTickets";

export const Route = createFileRoute("/_portal/client/requests_/$id")({
  head: () => ({ meta: [{ title: "Request — SBD BMS" }] }),
  component: TicketPage,
});

function TicketPage() {
  const { id } = Route.useParams();
  return <ClientTicketPage key={id} type="request" id={Number(id)} />;
}
