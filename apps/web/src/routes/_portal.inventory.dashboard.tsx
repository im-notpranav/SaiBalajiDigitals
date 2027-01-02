import { createFileRoute } from "@tanstack/react-router";
import { PageTabs } from "@/components/common/PageTabs";
import { stockSearch } from "@/components/inventory/search";
import { StockList, StockMoves, useGo } from "@/components/inventory/StockList";
import { PageHeader } from "@/components/layout/PageHeader";

/** The stock, for who keeps it (owner, 2027-01-02). */
export const Route = createFileRoute("/_portal/inventory/dashboard")({
  head: () => ({ meta: [{ title: "Stock — SBD BMS" }] }),
  validateSearch: stockSearch,
  component: InventoryDashboard,
});

function InventoryDashboard() {
  const search = Route.useSearch();
  const go = useGo();
  const tab = search.tab === "moves" ? "moves" : "stock";
  return (
    <>
      <PageHeader title="Stock" description="What the office has, what came in and what was given out." />
      <PageTabs label="Stock" tabs={[{ key: "stock", label: "Stock" }, { key: "moves", label: "In And Out" }]} value={tab} onChange={(t) => go({ tab: t === "stock" ? undefined : t, item: undefined })} />
      {tab === "moves" ? <StockMoves search={search} /> : <StockList search={search} />}
    </>
  );
}
