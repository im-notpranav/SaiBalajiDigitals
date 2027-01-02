import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { PettyBook, pettySearch } from "@/components/petty/PettyBook";

/** The petty cash executive's own box (owner, 2027-01-02). */
export const Route = createFileRoute("/_portal/petty/dashboard")({
  head: () => ({ meta: [{ title: "Petty Cash — SBD BMS" }] }),
  validateSearch: pettySearch,
  component: PettyDashboard,
});

function PettyDashboard() {
  return (
    <>
      <PageHeader title="Petty Cash" description="Money received, given out, spent and returned." />
      <PettyBook box={undefined} search={Route.useSearch()} />
    </>
  );
}
