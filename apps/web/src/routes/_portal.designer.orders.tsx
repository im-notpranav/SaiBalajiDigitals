import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import type { Order } from "@sb-oms/shared-types";
import { fetchOrders } from "@/api/orders";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { PageHeader } from "@/components/layout/PageHeader";
import { TableStateRow } from "@/components/layout/PageStates";
import { CsmTag } from "@/components/orders/CsmTag";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "@/components/orders/OrdersListFilters";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { OrderStageBadge } from "@/components/orders/StatusBadge";
import { DesignPathEditor } from "@/components/production/DesignPath";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRowLink } from "@/hooks/useRowLink";
import { storeLabel } from "@/lib/stores";

export const Route = createFileRoute("/_portal/designer/orders")({
  head: () => ({ meta: [{ title: "Orders — SBD BMS" }] }),
  validateSearch: parseOrdersSearch,
  component: DesignerOrders,
});

/** Orders still without a design location; the ones done are on the Completed page. */
function DesignerOrders() {
  const filters = useOrdersFilters(Route.useSearch());
  const { params } = filters;
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "designer", params],
    queryFn: () => fetchOrders(params),
    placeholderData: keepPreviousData,
  });
  const link = useRowLink();
  const orders: Order[] = data?.orders ?? [];
  const media = (o: Order) => [...new Set((o.items ?? []).map((i) => i.media))];
  const t = useTableTools(orders, {
    Order: (o) => o.order_no,
    Client: (o) => o.cash_name ?? o.client_name,
    CSM: (o) => o.creator_name ?? "—",
    "Line items": media,
  });

  return (
    <>
      <PageHeader title="Orders" description="Orders still without a design location. Search finds every order." crumbs={[{ label: "Designer", to: "/designer/dashboard" }, { label: "Orders" }]} />
      <OrdersFilterBar filters={filters} total={data?.pagination.total ?? 0} shown={orders.length} />
      <div className="mb-3 empty:hidden">{t.clearFilters}</div>
      <div className="surface-panel overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-nowrap">Order {t.filter("Order")}</TableHead>
              <TableHead className="whitespace-nowrap">Client {t.filter("Client")}</TableHead>
              <TableHead className="whitespace-nowrap">CSM {t.filter("CSM")}</TableHead>
              <TableHead className="whitespace-nowrap">Line items {t.filter("Line items")}</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead className="min-w-[18rem]">Design files</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || (error && !data) || t.rows.length === 0 ? (
              <TableStateRow colSpan={6} loading={isLoading} error={!data ? error : undefined} onRetry={() => refetch()} empty={{ title: "No orders match" }} />
            ) : (
              t.rows.map((o) => (
                <TableRow key={o.id} {...link({ to: "/designer/orders/$id", params: { id: String(o.id) } })}>
                  <TableCell>
                    <Link to="/designer/orders/$id" params={{ id: String(o.id) }} className="font-mono text-xs font-semibold text-primary hover:underline">
                      {o.order_no}
                    </Link>
                    {o.date && <div className="text-[11px] text-muted-foreground">{format(new Date(o.date), "dd MMM yyyy")}</div>}
                  </TableCell>
                  <TableCell>
                    <ClientName name={o.client_name} person={o.cash_name} />
                    <div className="text-xs text-muted-foreground">{storeLabel(o as never)}</div>
                  </TableCell>
                  <TableCell>
                    <CsmTag id={o.created_by} name={o.creator_name} compact />
                  </TableCell>
                  <TableCell className="max-w-[16rem] text-xs text-muted-foreground">{media(o).join(", ") || "—"}</TableCell>
                  <TableCell>
                    <OrderStageBadge order={o} />
                  </TableCell>
                  <TableCell>
                    <DesignPathEditor order={o} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <OrdersPager filters={filters} total={data?.pagination.total ?? 0} />
    </>
  );
}
