import { createFileRoute } from "@tanstack/react-router";
import { PurchasesPage } from "@/components/inventory/PurchasesPage";
import { stockSearch } from "@/components/inventory/search";
import { PageHeader } from "@/components/layout/PageHeader";

/** The purchase register (owner, 2027-01-02). */
export const Route = createFileRoute("/_portal/inventory/purchases")({
  head: () => ({ meta: [{ title: "Purchases — SBD BMS" }] }),
  validateSearch: stockSearch,
  component: InventoryPurchases,
});

function InventoryPurchases() {
  const search = Route.useSearch();
  return (
    <>
      <PageHeader title="Purchases" description="Every supplier's bill, paid and not paid." />
      <PurchasesPage search={search} />
    </>
  );
}
