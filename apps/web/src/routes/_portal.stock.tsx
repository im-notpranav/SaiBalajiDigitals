import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { stockQuery } from "@/api/inventory";
import { PageTabs } from "@/components/common/PageTabs";
import { GivePage } from "@/components/inventory/GivePage";
import { PurchasesPage } from "@/components/inventory/PurchasesPage";
import { stockSearch, type StockTab } from "@/components/inventory/search";
import { StockList, StockMoves, useGo } from "@/components/inventory/StockList";
import { PageHeader } from "@/components/layout/PageHeader";

/**
 * Stock and purchases for Admin, Cost Control and the Accountant (owner, 2027-01-02). Only the Admin
 * changes anything here, and only the Admin sees what an item costs.
 */
export const Route = createFileRoute("/_portal/stock")({
  head: () => ({ meta: [{ title: "Stock And Purchases — SBD BMS" }] }),
  validateSearch: stockSearch,
  component: StockPage,
});

function StockPage() {
  const search = Route.useSearch();
  const go = useGo();
  const write = !!useQuery(stockQuery).data?.can_edit;
  const tab: StockTab = search.tab ?? "stock";
  const tabs: { key: StockTab; label: string }[] = [
    { key: "stock", label: "Stock" },
    { key: "moves", label: "In And Out" },
    { key: "purchases", label: "Purchases" },
    ...(write ? [{ key: "give" as const, label: "Give Material" }] : []),
  ];
  return (
    <>
      <PageHeader title="Stock And Purchases" description="What the office has, what it bought and what went to each order." />
      <PageTabs label="Stock and purchases" tabs={tabs} value={tab} onChange={(t) => go({ tab: t === "stock" ? undefined : t, item: undefined })} />
      {tab === "moves" ? <StockMoves search={search} /> : tab === "purchases" ? <PurchasesPage search={search} /> : tab === "give" && write ? <GivePage search={search} /> : <StockList search={search} />}
    </>
  );
}
