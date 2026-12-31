import { createFileRoute } from "@tanstack/react-router";
import { OrderDetailsPage } from "@/components/client-portal/OrderStatus";

export const Route = createFileRoute("/_portal/client/order-status_/$id")({
  head: () => ({ meta: [{ title: "Order Details — SBD BMS" }] }),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  return <OrderDetailsPage key={id} id={Number(id)} />;
}
