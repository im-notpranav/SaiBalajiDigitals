import { ClientName, useShortClient } from "@/components/common/ClientName";
import {
  AgeBadge,
  AssignedAt,
  NO_FILTERS,
  WorkFilterBar,
  ageMatches,
  anyFilter,
  assignedAt,
  isMineDone,
  mineLeft,
  pendingFirst,
  lateEdge,
  orderAssignedAt,
  orderMatches,
  useMyOrders,
  whoMatches,
} from "@/components/production/my-work";
import { useAuth } from "@/lib/auth-store";
import { CsmTag } from "@/components/orders/CsmTag";
import { DesignPath } from "@/components/production/DesignPath";
import { MachineParts } from "@/components/production/MachinePicker";
import { Size } from "@/components/common/Size";
import { fetchMyMachineQueue } from "@/api/machines";
import { ViewTabs } from "@/components/common/ViewTabs";
import { MachineQueuePanel } from "@/components/production/MachineQueuePanel";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { completeOrderItem, returnOrderItem } from "@/api/orders";
import { CheckCircle2, CornerUpLeft, Flag, Loader2, Undo2 } from "lucide-react";
import { Fragment, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import type { Order, OrderItem } from "@sb-oms/shared-types";
import { storeLabel, storeSubLabel } from "@/lib/stores";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/friendly-error";
import { ROW_CLASS, useRowLink } from "@/hooks/useRowLink";

/** Orders drawn at once; a very long queue would freeze a phone. */
const ORDERS_SHOWN = 20;

type QueueFilter = "all" | "todo" | "flagged" | "done";

const QUEUE_FILTERS: { key: QueueFilter; label: string; empty: string }[] = [
  { key: "all", label: "All", empty: "Nothing assigned to you right now" },
  { key: "todo", label: "To do", empty: "Nothing left to do. Well done." },
  { key: "flagged", label: "On hold", empty: "None of your items are on hold" },
  { key: "done", label: "Finished", empty: "You haven't finished any items on active orders yet" },
];

export const Route = createFileRoute("/_portal/production/queue")({
  head: () => ({ meta: [{ title: "My Queue — SBD CRM" }] }),
  validateSearch: (search: Record<string, unknown>): { filter?: QueueFilter } => ({
    filter: QUEUE_FILTERS.some((f) => f.key === search.filter) ? (search.filter as QueueFilter) : undefined,
  }),
  component: ProductionQueue,
});

function ProductionQueue() {
  const queryClient = useQueryClient();
  const { filter = "all" } = Route.useSearch();
  const navigate = Route.useNavigate();

  const { data, isLoading, error, refetch } = useMyOrders();
  const { user } = useAuth();
  const short = useShortClient();
  const [filters, setFilters] = useState(NO_FILTERS);

  const completeMutation = useMutation({
    mutationFn: ({ orderId, itemId, done }: { orderId: number; itemId: number; done: boolean }) =>
      completeOrderItem(orderId, itemId, done),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      toast.success(vars.done ? "Marked complete" : "Reopened");
    },
    onError: (err: any) =>
      toast.error("Could not update item", { description: friendlyError(err) }),
  });

  /** The item being sent back, while its reason is typed. */
  const [returning, setReturning] = useState<{ order: Order; item: OrderItem } | null>(null);

  const [limit, setLimit] = useState(ORDERS_SHOWN);
  const link = useRowLink();
  const everyOrder: Order[] = pendingFirst(data ?? []);
  const orders = everyOrder
    .filter((o) => orderMatches(o, filters.q, short) && ageMatches(filters.age, o.date) && whoMatches(filters, o))
    .map((o) => (filters.media === "all" ? o : { ...o, items: (o.items ?? []).filter((i) => i.media === filters.media) }));
  const totalItems = everyOrder.reduce((n, o) => n + (o.items?.length ?? 0), 0);
  const toDo = everyOrder.reduce((n, o) => n + mineLeft(o), 0);
  // What waits on their machines is a list of its own: above this one, it pushed their own work
  // off the screen. With nothing of their own to do, the page opens on it.
  const { data: machineQueue } = useQuery({ queryKey: ["machine-queue"], queryFn: fetchMyMachineQueue, refetchInterval: 30_000 });
  const [picked, setPicked] = useState<"mine" | "machine" | null>(null);
  const list = picked ?? (filter === "all" && data && toDo === 0 && (machineQueue?.lines.length ?? 0) > 0 ? "machine" : "mine");
  const shows = (item: OrderItem) =>
    filter === "all" ||
    (filter === "todo" && !isMineDone(item)) ||
    (filter === "flagged" && !isMineDone(item) && !!item.is_flagged) ||
    (filter === "done" && isMineDone(item));
  const countOf = (key: QueueFilter) => {
    const all = orders.flatMap((o) => o.items ?? []);
    if (key === "todo") return all.filter((i) => !isMineDone(i)).length;
    if (key === "flagged") return all.filter((i) => !isMineDone(i) && i.is_flagged).length;
    if (key === "done") return all.filter(isMineDone).length;
    return all.length;
  };
  const shownOrders = orders.filter((o) => (o.items ?? []).some(shows));
  const shownItems = orders.flatMap((o) => o.items ?? []).filter(shows).length;

  /** The on-hold badge for a flagged item; shared by the phone list and the table. */
  const flagFor = (item: OrderItem) => (
    <>
      <MachineParts parts={item.parts} className="mt-1" />
      {item.is_flagged && (
        <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
          <Flag className="h-3 w-3" /> Flagged — on hold
          {item.flag_reason && <span className="font-normal opacity-80">({item.flag_reason})</span>}
        </div>
      )}
    </>
  );

  /** Mark complete, or the done state with a reopen button. */
  const actionFor = (order: (typeof orders)[number], item: OrderItem) => (
    <>
      {isMineDone(item) ? (
        <div className="flex items-center justify-end gap-2">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
            <CheckCircle2 className="h-3.5 w-3.5" /> {item.production_completed ? "Complete" : "Done (mine)"}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 md:h-7 md:w-7"
            title="Reopen"
            aria-label={`Reopen item ${item.s_no}, ${item.media}`}
            disabled={completeMutation.isPending}
            onClick={() => completeMutation.mutate({ orderId: order.id, itemId: item.id!, done: false })}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            className="text-orange-700 hover:bg-orange-500/10 hover:text-orange-800 dark:text-orange-300"
            disabled={completeMutation.isPending}
            title="Not yours to do? Send it back to the Production Executive"
            aria-label={`Send back item ${item.s_no}, ${item.media}`}
            onClick={() => setReturning({ order, item })}
          >
            <CornerUpLeft className="mr-1 h-3.5 w-3.5" aria-hidden /> Send back
          </Button>
          <Button
            size="sm"
            disabled={completeMutation.isPending || item.is_flagged}
            title={item.is_flagged ? "Flagged items must be resolved by an admin first" : undefined}
            onClick={() => completeMutation.mutate({ orderId: order.id, itemId: item.id!, done: true })}
          >
            Mark complete
          </Button>
        </div>
      )}
    </>
  );

  return (
    <>
      <PageHeader
        title="My Queue"
        description="Your items. Mark each complete when done."
        crumbs={[{ label: "Production", to: "/production/dashboard" }, { label: "Queue" }]}
      />
      <div className="mb-4">
        <ViewTabs
          label="Queue"
          views={[
            { key: "mine", label: "My queue" },
            { key: "machine", label: "Machine queue" },
          ]}
          value={list}
          counts={{ mine: toDo, machine: machineQueue?.lines.length ?? 0 }}
          onChange={setPicked}
        />
      </div>
      {list === "machine" ? <MachineQueuePanel /> : <>
      {totalItems > 0 && <WorkFilterBar value={filters} onChange={setFilters} orders={everyOrder} withQueue={false} label="Search my queue" />}

      {totalItems > 0 && (
        <div className="mb-4 inline-flex flex-wrap rounded-xl border p-1" role="group" aria-label="Show items">
          {QUEUE_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => navigate({ search: { filter: f.key === "all" ? undefined : f.key }, replace: true })}
              className={
                filter === f.key
                  ? "min-h-9 rounded-lg bg-primary px-3 py-1 text-sm text-primary-foreground"
                  : "min-h-9 rounded-lg px-3 py-1 text-sm text-muted-foreground hover:bg-muted/50"
              }
            >
              {f.label} <span className="tabular-nums">({countOf(f.key)})</span>
            </button>
          ))}
        </div>
      )}

      {isLoading ? (
        <LoadingState label="Loading your queue…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load your queue" error={error} onRetry={() => refetch()} />
      ) : shownItems === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title={totalItems > 0 && anyFilter(filters) ? "No item matches your search and filters" : QUEUE_FILTERS.find((f) => f.key === filter)!.empty}
        />
      ) : (
        <div className="space-y-4">
          {shownOrders.slice(0, limit).map((order, n, list) => {
            const allItems = order.items ?? [];
            const items = [...allItems.filter(shows)].sort((a, b) => Number(isMineDone(a)) - Number(isMineDone(b)));
            const done = allItems.filter(isMineDone).length;
            const left = mineLeft(order);
            const { className: _link, ...open } = link({ to: "/production/orders/$id", params: { id: String(order.id) } });
            const startsFinished = left === 0 && n > 0 && mineLeft(list[n - 1]!) > 0;

            return (
              <Fragment key={order.id}>
              {startsFinished && <h3 className="pt-2 text-sm font-semibold text-muted-foreground">Finished</h3>}
              <section className={cn("surface-panel overflow-hidden p-0", lateEdge(order.date, done === allItems.length))}>
                <div {...open} className={cn("flex flex-wrap items-center justify-between gap-3 border-b p-3 transition-colors hover:bg-muted/40 sm:p-4", ROW_CLASS)}>
                  <div>
                    <h3 className="font-semibold">
                      <Link
                        to="/production/orders/$id"
                        params={{ id: String(order.id) }}
                        className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {order.order_no}
                      </Link>
                    </h3>
                    <CsmTag id={order.created_by} name={order.creator_name} withIcon className="text-xs" />
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      <ClientName name={order.client_name} /> · {storeLabel(order as any)}{storeSubLabel(order as any) ? ` (${storeSubLabel(order as any)})` : ""}
                    </p>
                    <AssignedAt at={orderAssignedAt(order, user?.id)} className="mt-1" />
                    <DesignPath path={order.design_path} className="mt-2" />
                  </div>
                  <div className="grid justify-items-end gap-1 text-right text-xs">
                    {done < allItems.length && <AgeBadge date={order.date} />}
                    <div className="uppercase tracking-wider text-muted-foreground">My items</div>
                    <div className="font-semibold">{done} of {allItems.length} complete</div>
                  </div>
                </div>

                {/* Phones: one row per item with the button full width under it. */}
                <ul className="divide-y md:hidden">
                  {items.map((item: OrderItem) => (
                    <li key={item.id} className="grid gap-2 p-4 text-sm">
                      <div>
                        <span className="text-muted-foreground">{item.s_no}. </span>
                        <span className="font-medium">{item.media}</span>
                        <div className="text-xs text-muted-foreground tabular-nums">
                          <Size w={item.width_inches} h={item.height_inches} unit="in" /> · Qty {item.qty} · {(item.total_sft || 0).toFixed(2)} sft
                        </div>
                        <AssignedAt at={assignedAt(item, user?.id)} />
                        {flagFor(item)}
                      </div>
                      <div className="flex justify-end [&>button]:h-11 [&>button]:w-full">{actionFor(order, item)}</div>
                    </li>
                  ))}
                </ul>
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-12 text-center">#</TableHead>
                        <TableHead>Media</TableHead>
                        <TableHead className="text-right">Size (in)</TableHead>
                        <TableHead className="text-right">Qty</TableHead>
                        <TableHead className="text-right">Total Sft</TableHead>
                        <TableHead>Assigned</TableHead>
                        <TableHead className="text-right w-44">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((item: OrderItem) => (
                        <TableRow key={item.id}>
                          <TableCell className="text-center text-muted-foreground">{item.s_no}</TableCell>
                          <TableCell className="font-medium">
                            {item.media}
                            {flagFor(item)}
                          </TableCell>
                          <TableCell className="text-right"><Size w={item.width_inches} h={item.height_inches} /></TableCell>
                          <TableCell className="text-right">{item.qty}</TableCell>
                          <TableCell className="text-right">{(item.total_sft || 0).toFixed(2)}</TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                            {assignedAt(item, user?.id) ? format(new Date(assignedAt(item, user?.id)!), "dd MMM yyyy, h:mm a") : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            {actionFor(order, item)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </section>
              </Fragment>
            );
          })}
          {shownOrders.length > limit && (
            <div className="text-center">
              <Button variant="outline" size="sm" onClick={() => setLimit((v) => v + ORDERS_SHOWN)}>
                Show {Math.min(ORDERS_SHOWN, shownOrders.length - limit)} more of {shownOrders.length - limit} orders
              </Button>
            </div>
          )}
        </div>
      )}
      </>}
      <SendBackDialog target={returning} onClose={() => setReturning(null)} />
    </>
  );
}

/**
 * Sending back an item given by mistake: the reason goes to every Production Manager, the item
 * leaves this person's queue and shows as sent back on Assign Work until someone else gets it.
 */
function SendBackDialog({ target, onClose }: { target: { order: Order; item: OrderItem } | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => returnOrderItem(target!.order.id, target!.item.id!, reason.trim()),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      toast.success("Sent back to the Production Executive");
      setReason("");
      onClose();
    },
    onError: (err: any) =>
      toast.error("Could not send it back", { description: friendlyError(err) }),
  });
  const ok = reason.trim().length >= 3;

  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send this item back?</DialogTitle>
          <DialogDescription>
            {target
              ? `${target.order.order_no}, item ${target.item.s_no}: ${target.item.media}. It leaves your queue and the Production Executive is told why.`
              : null}
          </DialogDescription>
        </DialogHeader>
        <form
          id="send-back-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) send.mutate();
          }}
          className="grid gap-2"
        >
          <Label htmlFor="send-back-reason">Why can't you do it?</Label>
          <Textarea
            id="send-back-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Not our media, this is a vinyl job"
            maxLength={500}
            rows={3}
            autoFocus
          />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="send-back-form" disabled={!ok || send.isPending}>
            {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            Send back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
