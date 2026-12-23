import { createFileRoute, Link } from "@tanstack/react-router";
import { Download, Edit } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "@/components/orders/OrdersListFilters";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { OrdersTable } from "@/components/orders/OrdersTable";
import { Button, buttonVariants } from "@/components/ui/button";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchOrders, fetchWaitingOrderCount, exportOrders } from "@/api/orders";

/** An order the Admin allotted to this CSM, with no stores or items yet. */
const WAITING_LABEL = "Allotted — add line items";

export const Route = createFileRoute("/_portal/employee/orders")({
  head: () => ({ meta: [{ title: "My Orders — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: MyOrders,
});

function MyOrders() {
  const filters = useOrdersFilters(Route.useSearch());
  const { params } = filters;

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "employee", params],
    queryFn: () => fetchOrders(params),
    placeholderData: keepPreviousData,
  });
  const { data: waitingCount } = useQuery({
    queryKey: ["orders", "waiting-count"],
    queryFn: fetchWaitingOrderCount,
  });



  const orders = data?.orders || [];
  const total = data?.pagination?.total || orders.length;

  return (
    <>
      <PageHeader
        title="My Orders"
        description="Orders you created."
        crumbs={[{ label: "Employee" }, { label: "My Orders" }]}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="rounded-xl shadow-soft" onClick={() => exportOrders(params)}>
              <Download className="mr-2 h-4 w-4" /> Export matching orders
            </Button>
          </div>
        }
      />

      <OrdersFilterBar
        filters={filters}
        total={total}
        shown={orders.length}
        waiting={{ label: WAITING_LABEL, count: waitingCount }}
      />
      <OrdersTable
        loading={isLoading}
        error={error}
        onRetry={() => refetch()}
        orders={orders} 
        waitingLabel={WAITING_LABEL}
        rowLink={(o) => ({ to: "/employee/orders/$id", params: { id: String(o.id) } })}
        emptyText={filters.search.waiting ? "Nothing is waiting for your line items." : undefined}
        action={(o) => (
          <div className="flex justify-end gap-2">
            <Link to="/employee/orders/$id" params={{ id: String(o.id) }} className={buttonVariants({ size: "sm", variant: "ghost" })}>
              View
            </Link>
            {/* Header fields (store, location, PO) stay editable past billing, so the
                link follows the header rule, not the line-item one. */}
            {["Active", "Installed", "BillingCompleted", "Pending"].includes(o.status) && (
              <Link to="/employee/edit-order/$id" params={{ id: String(o.id) }} className={buttonVariants({ size: "sm", variant: "outline" })}>
                <Edit className="mr-1 h-3.5 w-3.5" /> {o.store_count === 0 ? "Add Line Items" : "Edit"}
              </Link>
            )}
          </div>
        )}
      />
      <OrdersPager filters={filters} total={total} />
    </>
  );
}
