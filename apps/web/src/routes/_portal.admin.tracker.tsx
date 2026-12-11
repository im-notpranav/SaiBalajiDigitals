import { createFileRoute } from "@tanstack/react-router";
import { ProductionTracker } from "@/components/production/ProductionTracker";

export const Route = createFileRoute("/_portal/admin/tracker")({
  head: () => ({ meta: [{ title: "Production Tracker — SBD OMS" }] }),
  component: () => <ProductionTracker crumbs={[{ label: "Production" }, { label: "Tracker" }]} />,
});
