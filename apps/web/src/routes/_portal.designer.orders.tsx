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
import { parseOrdersSearch, type OrdersSearch } from "@/components/orders/orders-search";
import { OrderStageBadge } from "@/components/orders/StatusBadge";
import { DesignPathEditor } from "@/components/production/DesignPath";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRowLink } from "@/hooks/useRowLink";
import { storeLabel } from "@/lib/stores";

type DesignFilter = "missing" | "set";
type Search = OrdersSearch & { design?: DesignFilter };

export const Route = createFileRoute("/_portal/designer/orders")({
  head: () => ({ meta: [{ title: "Orders — SBD CRM" }] }),
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...parseOrdersSearch(search),
    design: search.design === "missing" || search.design === "set" ? search.design : undefined,
  }),
  component: DesignerOrders,
});

const VIEWS: { key: DesignFilter | undefined; label: string }[] = [
  { key: undefined, label: "All" },
  { key: "missing", label: "Without a location" },
  { key: "set", label: "With a location" },
];

function DesignerOrders() {
  const { design, ...search } = Route.useSearch();
  const navigate = Route.useNavigate();
  const filters = useOrdersFilters(search);
  const params = { ...filters.params, design };
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "designer", params],
    queryFn: () => fetchOrders(params as never),
    placeholderData: keepPreviousData,
  });
  const link = useRowLink();
  const orders: Order[] = data?.orders ?? [];
  const media = (o: Order) => [...new Set((o.items ?? []).map((i) => i.media))];
  const t = useTableTools(orders, {
    Order: (o) => o.order_no,
    Client: (o) => o.client_name,
    CSM: (o) => o.creator_name ?? "—",
    "Line items": media,
  });

  return (
    <>
      <PageHeader title="Orders" description="Every order. Add the location of its design files." crumbs={[{ label: "Designer", to: "/designer/dashboard" }, { label: "Orders" }]} />
      <OrdersFilterBar filters={filters} total={data?.pagination.total ?? 0} shown={orders.length} />
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Design files">
        {VIEWS.map((v) => (
          <button
            key={v.label}
            type="button"
            aria-pressed={design === v.key}
            onClick={() => navigate({ search: (prev: Search) => ({ ...prev, design: v.key, page: undefined }), replace: true })}
            className={
              design === v.key
                ? "min-h-9 rounded-full border border-primary bg-primary/10 px-3 text-xs font-medium text-primary"
                : "min-h-9 rounded-full border px-3 text-xs font-medium text-muted-foreground hover:bg-muted/50"
            }
          >
            {v.label}
          </button>
        ))}
        {t.clearFilters}
      </div>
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
                    <ClientName name={o.client_name} />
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
