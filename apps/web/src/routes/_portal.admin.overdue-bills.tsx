import { createFileRoute } from "@tanstack/react-router";
import { OverdueBillsPage } from "@/components/billing/OverdueBillsPage";

/** The Admin's view of bills past the client's credit days (D4), the same as Accounts sees. */
export const Route = createFileRoute("/_portal/admin/overdue-bills")({
  head: () => ({ meta: [{ title: "Overdue Bills — SBD OMS" }] }),
  component: () => <OverdueBillsPage crumbs={[{ label: "Dashboard", to: "/admin/dashboard" }, { label: "Overdue bills" }]} orderPath="/admin/orders/$id" />,
});
