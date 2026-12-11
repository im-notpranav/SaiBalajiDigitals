import { createFileRoute } from "@tanstack/react-router";
import { CostControlDashboard } from "@/components/payments/CostControlDashboard";

export const Route = createFileRoute("/_portal/cost-control/dashboard")({
  head: () => ({ meta: [{ title: "Cost Control — SBD OMS" }] }),
  component: CostControlDashboard,
});
