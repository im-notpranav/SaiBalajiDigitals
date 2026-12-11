import { createFileRoute } from "@tanstack/react-router";
import { OverdueBillsPage } from "@/components/billing/OverdueBillsPage";

export const Route = createFileRoute("/_portal/accountant/overdue")({
  head: () => ({ meta: [{ title: "Overdue Bills — SBD OMS" }] }),
  component: () => <OverdueBillsPage crumbs={[{ label: "Accountant" }, { label: "Overdue" }]} />,
});
