import { createFileRoute } from "@tanstack/react-router";
import { LeadsPage } from "@/components/leads/LeadsPage";

export const Route = createFileRoute("/_portal/employee/leads")({
  head: () => ({ meta: [{ title: "Leads — SBD BMS" }] }),
  component: () => <LeadsPage base="/employee" />,
});
