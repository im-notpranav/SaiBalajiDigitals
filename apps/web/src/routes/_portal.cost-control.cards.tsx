import { createFileRoute } from "@tanstack/react-router";
import { FuelCardsPanel } from "@/components/fuel/FuelCards";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/cost-control/cards")({
  head: () => ({ meta: [{ title: "Credit Cards — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="Credit Cards" description="Cards that pay for fuel, and the vehicles each one is given to." crumbs={[{ label: "Cost Control" }, { label: "Credit Cards" }]} />
      <FuelCardsPanel />
    </>
  ),
});
