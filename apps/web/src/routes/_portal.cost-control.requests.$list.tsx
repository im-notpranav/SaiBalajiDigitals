import { createFileRoute } from "@tanstack/react-router";
import { CostControlModule } from "@/components/payments/CostControlDashboard";

export const Route = createFileRoute("/_portal/cost-control/requests/$list")({
  head: () => ({ meta: [{ title: "Payment Requests — SBD BMS" }] }),
  component: () => <CostControlModule slug={Route.useParams().list} />,
});
