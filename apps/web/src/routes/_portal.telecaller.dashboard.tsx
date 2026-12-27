import { createFileRoute } from "@tanstack/react-router";
import { LeadsPage } from "@/components/leads/LeadsPage";

export const Route = createFileRoute("/_portal/telecaller/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard — SBD CRM" }] }),
  component: () => <LeadsPage base="/telecaller" home />,
});
