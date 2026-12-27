import { createFileRoute } from "@tanstack/react-router";
import { LeadsPage } from "@/components/leads/LeadsPage";

export const Route = createFileRoute("/_portal/admin/leads")({
  head: () => ({ meta: [{ title: "Leads — SBD CRM" }] }),
  component: () => <LeadsPage base="/admin" />,
});
