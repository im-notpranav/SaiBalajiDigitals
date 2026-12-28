import { createFileRoute } from "@tanstack/react-router";
import { LeadDetailPage } from "@/components/leads/LeadDetailPage";

export const Route = createFileRoute("/_portal/telecaller/leads_/$id")({
  head: () => ({ meta: [{ title: "Lead — SBD BMS" }] }),
  component: LeadPage,
});

function LeadPage() {
  const { id } = Route.useParams();
  return <LeadDetailPage key={id} base="/telecaller" id={Number(id)} />;
}
