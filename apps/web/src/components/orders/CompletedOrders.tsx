import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import type { Order } from "@sb-oms/shared-types";
import { exportOrders, fetchOrders } from "@/api/orders";
import { Button } from "@/components/ui/button";
import type { RowLinkTarget } from "@/hooks/useRowLink";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "./OrdersListFilters";
import { OrdersTable } from "./OrdersTable";
import type { OrdersSearch } from "./orders-search";

/**
 * The orders on a role's Completed page (owner, 2026-12-25): their own part is done. The API
 * decides what that means for each role (partPending in orders.controller.ts).
 */
export function CompletedOrders({
  search,
  rowLink,
  showAmount = true,
  showCreator = true,
  canExport = false,
}: {
  search: OrdersSearch;
  rowLink: (o: Order) => RowLinkTarget | null;
  showAmount?: boolean;
  showCreator?: boolean;
  canExport?: boolean;
}) {
  const filters = useOrdersFilters(search, undefined, true);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "completed", filters.params],
    queryFn: () => fetchOrders(filters.params),
    placeholderData: keepPreviousData,
  });
  const orders: Order[] = data?.orders ?? [];
  const total = Number(data?.pagination.total) || 0;
  return (
    <>
      <OrdersFilterBar filters={filters} total={total} shown={orders.length} />
      {canExport && total > 0 && (
        <div className="mb-3 flex justify-end">
          <Button variant="secondary" size="sm" className="rounded-xl" onClick={() => exportOrders(filters.params)}>
            <Download className="mr-2 h-4 w-4" aria-hidden /> Export matching orders
          </Button>
        </div>
      )}
      <OrdersTable
        loading={isLoading}
        error={data ? undefined : error}
        onRetry={() => refetch()}
        orders={orders}
        showCreator={showCreator}
        showAmount={showAmount}
        rowLink={rowLink}
        emptyText={filters.debouncedQ ? "No completed order matches." : "Nothing completed yet."}
      />
      <OrdersPager filters={filters} total={total} />
    </>
  );
}
