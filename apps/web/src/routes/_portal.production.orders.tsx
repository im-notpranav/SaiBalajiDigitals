import { useTableTools } from "@/components/common/TableTools";
import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Flag, PackageSearch } from "lucide-react";
import { format } from "date-fns";
import type { Order } from "@sb-oms/shared-types";
import { fetchOrders } from "@/api/orders";
import { ClientName } from "@/components/common/ClientName";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { PageHeader } from "@/components/layout/PageHeader";
import { CsmTag } from "@/components/orders/CsmTag";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "@/components/orders/OrdersListFilters";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { AgeBadge, isMineDone, lateEdge, mineLeft, orderAssignedAt } from "@/components/production/my-work";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRowLink } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { storeLabel, storeSubLabel } from "@/lib/stores";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/production/orders")({
  head: () => ({ meta: [{ title: "My Orders — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: OperatorOrders,
});

/** Pending while the order is in production and a line of this operator's is unfinished. */
const isPending = (o: Order) => o.status === "Active" && mineLeft(o) > 0;

/** Every order this operator has had a line on, finished ones too: pending first, then completed. */
function OperatorOrders() {
  const search = Route.useSearch();
  const filters = useOrdersFilters({ ...search, section: search.section ?? "all" });
  const { params } = filters;
  const { user } = useAuth();
  const link = useRowLink();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "operator", params],
    queryFn: () => fetchOrders(params),
    placeholderData: keepPreviousData,
  });
  const orders = (data?.orders ?? []) as Order[];
  const t = useTableTools(orders, {
    Order: (o) => o.order_no,
    Client: (o) => o.client_name,
    Store: (o) => storeLabel(o),
    Assigned: { date: (o) => orderAssignedAt(o, user?.id) },
    Age: { date: (o) => o.date },
    "My work": (o) => (isPending(o) ? "Pending" : "Completed"),
  });
  const total = Number(data?.pagination.total) || 0;
  const open = (o: Order) => link({ to: "/production/orders/$id", params: { id: String(o.id) } });

  const assigned = (o: Order) => {
    const at = orderAssignedAt(o, user?.id);
    return at ? format(new Date(at), "dd MMM yyyy") : "—";
  };
  const orderNo = (o: Order) => (
    <Link to="/production/orders/$id" params={{ id: String(o.id) }} className="font-mono text-sm font-semibold text-primary hover:underline">
      {o.order_no}
    </Link>
  );
  const progress = (o: Order) => {
    const lines = o.items ?? [];
    const held = isPending(o) && lines.some((i) => i.is_flagged && !isMineDone(i));
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {isPending(o) ? (
          <span className="whitespace-nowrap rounded-full bg-brand-orange/15 px-2.5 py-1 text-xs font-medium text-orange-700 dark:text-orange-300">
            Pending, {mineLeft(o)} to do
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-success/15 px-2.5 py-1 text-xs font-medium text-success">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Completed
          </span>
        )}
        {held && (
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-destructive">
            <Flag className="h-3 w-3" aria-hidden /> On hold
          </span>
        )}
      </span>
    );
  };
  const made = (o: Order) => `${(o.items ?? []).filter(isMineDone).length} of ${o.items?.length ?? 0}`;

  return (
    <>
      <PageHeader
        title="My Orders"
        description="Every order you have worked on. Pending ones come first."
        crumbs={[{ label: "Production", to: "/production/dashboard" }, { label: "My Orders" }]}
      />
      <OrdersFilterBar filters={filters} total={total} shown={orders.length} activeLabel="Pending" />
      {isLoading ? (
        <LoadingState label="Loading your orders…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load your orders" error={error} onRetry={() => refetch()} />
      ) : orders.length === 0 ? (
        <EmptyState icon={PackageSearch} title={filters.debouncedQ ? "No order matches your search" : "No orders here yet"} />
      ) : (
        <>
          <ul className="grid gap-3 md:hidden">
            {orders.map((o) => {
              const { className, ...row } = open(o);
              return (
                <li key={o.id} {...row} className={cn("surface-panel grid gap-2 p-4", lateEdge(o.date, !isPending(o)), className)}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      {orderNo(o)} <CsmTag id={o.created_by} name={o.creator_name} compact />
                      <div className="truncate font-medium"><ClientName name={o.client_name} /></div>
                    </div>
                    {progress(o)}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {storeLabel(o)}
                    {storeSubLabel(o) && <span className="text-xs"> · {storeSubLabel(o)}</span>}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{made(o)} of your lines made · Assigned {assigned(o)}</span>
                    {isPending(o) && <AgeBadge date={o.date} />}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="surface-panel hidden overflow-x-auto p-0 md:block">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead>Order #{t.filter("Order")}</TableHead>
                  <TableHead>Client{t.filter("Client")}</TableHead>
                  <TableHead>Store{t.filter("Store")}</TableHead>
                  <TableHead className="whitespace-nowrap">My lines made</TableHead>
                  <TableHead>Assigned{t.filter("Assigned")}</TableHead>
                  <TableHead>Age{t.filter("Age")}</TableHead>
                  <TableHead>My work{t.filter("My work")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.rows.map((o) => (
                  <TableRow key={o.id} {...open(o)}>
                    <TableCell className="whitespace-nowrap">
                      {orderNo(o)}
                      <div><CsmTag id={o.created_by} name={o.creator_name} compact /></div>
                    </TableCell>
                    <TableCell className="font-medium"><ClientName name={o.client_name} /></TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {storeLabel(o)}
                      {storeSubLabel(o) && <div className="text-xs text-muted-foreground/70">{storeSubLabel(o)}</div>}
                    </TableCell>
                    <TableCell className="tabular-nums">{made(o)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{assigned(o)}</TableCell>
                    <TableCell>{isPending(o) ? <AgeBadge date={o.date} /> : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{progress(o)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <OrdersPager filters={filters} total={total} />
        </>
      )}
    </>
  );
}
