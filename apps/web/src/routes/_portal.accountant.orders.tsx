import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "@/components/orders/OrdersListFilters";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { OrdersTable } from "@/components/orders/OrdersTable";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchOrders, exportOrders } from "@/api/orders";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_portal/accountant/orders")({
  head: () => ({ meta: [{ title: "Company Orders — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: AccountantOrders,
});

function AccountantOrders() {
  const filters = useOrdersFilters(Route.useSearch());
  const { params } = filters;

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "accountant", params],
    queryFn: () => fetchOrders(params),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title="All Orders"
        description="Orders with at least one store installed, billed or paid. Click an order for its details and bills. Open Payment Update to find any other order."
        crumbs={[{ label: "Accountant" }, { label: "All Orders" }]}
        actions={
          <Button variant="secondary" className="rounded-xl shadow-soft" onClick={() => exportOrders(params)}>
            <Download className="mr-2 h-4 w-4" /> Export matching orders
          </Button>
        }
      />
      
      <OrdersFilterBar
        filters={filters}
        total={data?.pagination?.total || data?.orders?.length || 0}
        shown={data?.orders?.length || 0}
      />
      <OrdersTable
        loading={isLoading}
        error={error}
        onRetry={() => refetch()}
        orders={data?.orders || []} 
        showCreator
        rowLink={(o) => ({ to: "/accountant/billing/$id", params: { id: String(o.id) } })}
      />
      <OrdersPager filters={filters} total={data?.pagination?.total || 0} />
    </>
  );
}
