import { createFileRoute } from "@tanstack/react-router";
import { GivePage } from "@/components/inventory/GivePage";
import { stockSearch } from "@/components/inventory/search";
import { PageHeader } from "@/components/layout/PageHeader";

/** Material given to an order, and what comes back (owner, 2027-01-02). */
export const Route = createFileRoute("/_portal/inventory/give")({
  head: () => ({ meta: [{ title: "Give Material — SBD BMS" }] }),
  validateSearch: stockSearch,
  component: InventoryGive,
});

function InventoryGive() {
  const search = Route.useSearch();
  return (
    <>
      <PageHeader title="Give Material" description="Pick who goes and the order, then the items." />
      <GivePage search={search} />
    </>
  );
}
