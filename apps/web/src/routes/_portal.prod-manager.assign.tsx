import { useShortClient } from "@/components/common/ClientName";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { fetchOrders } from "@/api/orders";
import { fetchMachines, machinesOfBranch } from "@/api/machines";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { CheckCheck, CheckCircle2, Search, X } from "lucide-react";
import { FilterChip } from "@/components/dashboard/DashboardBits";
import type { Order, OrderItem } from "@sb-oms/shared-types";
import { AssignOrderSection, isPlaced } from "@/components/orders/AssignOrderSection";
import { ProductionCompleteDialog } from "@/components/orders/ProductionCompleteDialog";
import { Button } from "@/components/ui/button";

type AssignFilter = "unassigned" | "flagged";

export const Route = createFileRoute("/_portal/prod-manager/assign")({
  head: () => ({ meta: [{ title: "Assign Work — SBD BMS" }] }),
  validateSearch: (search: Record<string, unknown>): { order?: number; filter?: AssignFilter } => {
    const order = Number(search.order);
    return {
      order: Number.isInteger(order) && order > 0 ? order : undefined,
      filter: search.filter === "unassigned" || search.filter === "flagged" ? search.filter : undefined,
    };
  },
  component: ProdManagerAssignPage,
});

/** The most the orders API returns at once. */
const ORDER_LIMIT = 200;

function ProdManagerAssignPage() {
  const { order: orderId, filter } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [q, setQ] = useState("");
  /** Finished orders are on the Completed page; a search looks through those still open too. */
  const searching = q.trim() !== "";
  /** The order whose items are ticked; ticking in another order starts over there. */
  const [activeOrder, setActiveOrder] = useState<number | null>(null);
  /** Orders ticked to be marked complete together. */
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState(false);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "prod-manager", orderId ?? null, searching],
    queryFn: () => fetchOrders({ limit: ORDER_LIMIT, items: "full", ...(orderId ? { order_id: orderId } : searching ? {} : { section: "active" }) }),
    placeholderData: keepPreviousData,
  });

  const { data: machineData } = useQuery({ queryKey: ["machines"], queryFn: fetchMachines });
  const machines = (machineData?.machines ?? []).filter((m) => m.is_active);
  const [machine, setMachine] = useState("all");

  const allOrders: Order[] = data?.orders ?? [];
  const short = useShortClient();
  const term = q.trim().toLowerCase();
  const itemShows = (item: OrderItem) =>
    filter === "unassigned"
      ? !item.production_completed && !isPlaced(item)
      : filter === "flagged"
        ? !!item.is_flagged
        : true;
  const orders = allOrders.filter(
    (o) =>
      (!orderId || o.id === orderId) &&
      // Active only, the same orders the dashboard counted when it linked here.
      (!filter || (o.status === "Active" && (o.items ?? []).some(itemShows))) &&
      (machine === "all" || (o.items ?? []).some((i) => [i.machine_id, ...(i.parts ?? []).map((p) => p.machine_id)].some((id) => String(id) === machine) && !i.production_completed)) &&
      (!term ||
        [
          o.order_no,
          o.client_name,
          short(o.client_name, o.cash_name),
          o.creator_name,
          ...(o.stores ?? []).flatMap((s) => [s.store_name, s.location]),
          ...(o.items ?? []).map((i) => i.media),
        ].some((v) => (v ?? "").toLowerCase().includes(term))),
  );
  const narrowed = !!orderId || !!filter || !!term || machine !== "all";
  /** Orders that can still be marked complete: Active, with an open item that isn't flagged. */
  const completable = orders.filter(
    (o) => o.status === "Active" && (o.items ?? []).some((i) => !i.production_completed && !i.is_flagged),
  );
  const pickedShown = completable.filter((o) => picked.has(o.id));
  const allPicked = completable.length > 0 && pickedShown.length === completable.length;
  const pick = (id: number, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const focused = orderId ? allOrders.find((o) => o.id === orderId) : undefined;

  return (
    <>
      <PageHeader
        title="Assign Work"
        description="Tick items and pick a machine. Every operator on it sees the work."
        crumbs={[{ label: "Production Executive", to: "/prod-manager/dashboard" }, { label: "Assign Work" }]}
      />

      <div className="surface-panel mb-4 flex flex-wrap items-center gap-3 p-3">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search by order number, client, CSM, store or media"
            placeholder="Order, client, CSM, store or media"
            className="pl-9"
          />
        </div>
        <Select value={machine} onValueChange={setMachine}>
          <SelectTrigger className="h-9 w-full sm:w-44" aria-label="Machine">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Every machine</SelectItem>
            {machines.map((m) => (
              <SelectItem key={m.id} value={String(m.id)}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show orders with">
          {(["unassigned", "flagged"] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() =>
                navigate({ search: { order: orderId, filter: filter === f ? undefined : f }, replace: true })
              }
              className={
                filter === f
                  ? "h-9 rounded-md border border-primary bg-primary/10 px-3 text-xs font-medium text-primary"
                  : "h-9 rounded-md border px-3 text-xs font-medium text-muted-foreground hover:bg-muted/50"
              }
            >
              {f === "unassigned" ? "Items with no machine" : "Flagged items"}
            </button>
          ))}
          {orderId && (
            <FilterChip
              label={focused ? `Only ${focused.order_no}` : "One order"}
              onClear={() => navigate({ search: { filter }, replace: true })}
            />
          )}
        </div>
        <div className="w-full text-xs text-muted-foreground sm:ml-auto sm:w-auto">
          {orders.length} of {data?.pagination?.total ?? allOrders.length} orders
        </div>
        {completable.length > 0 && (
          <div className="flex w-full flex-wrap items-center gap-2 border-t pt-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setPicked(allPicked ? new Set() : new Set(completable.map((o) => o.id)))}
            >
              {allPicked ? "Unpick all" : `Pick all ${completable.length} pending ${completable.length === 1 ? "order" : "orders"}`}
            </Button>
            {pickedShown.length > 0 && (
              <>
                <Button size="sm" onClick={() => setConfirming(true)}>
                  <CheckCheck className="mr-1.5 h-4 w-4" aria-hidden /> Mark {pickedShown.length}{" "}
                  {pickedShown.length === 1 ? "order" : "orders"} complete
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())} aria-label="Clear picked orders">
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </>
            )}
            <span className="text-xs text-muted-foreground">Tick orders by their number, or pick them all.</span>
          </div>
        )}
      </div>
      <ProductionCompleteDialog
        request={confirming ? pickedShown.map((o) => ({ order_id: o.id })) : null}
        what={pickedShown.length === 1 ? pickedShown[0]!.order_no : `${pickedShown.length} orders`}
        onClose={() => setConfirming(false)}
        onDone={() => setPicked(new Set())}
      />

      {isLoading ? (
        <LoadingState label="Loading orders…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load orders" error={error} onRetry={() => refetch()} />
      ) : orders.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title={narrowed ? "No orders match" : "No active orders to assign"}
          description={narrowed ? "Clear the search or filters above to see every order." : undefined}
        />
      ) : (
        <div className="space-y-3">
          {orders.map((order, i) => (
            <AssignOrderSection
              key={order.id}
              order={order}
              machines={machinesOfBranch(machines, order.branch_id)}
              active={activeOrder === order.id}
              onActivate={() => setActiveOrder(order.id)}
              picked={picked.has(order.id)}
              onPick={(on) => pick(order.id, on)}
              // The first is open; the others open with a click, or all of them once the list is narrowed.
              startOpen={narrowed || i === 0}
            />
          ))}
        </div>
      )}
    </>
  );
}
