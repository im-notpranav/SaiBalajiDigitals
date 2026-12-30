import { NameText } from "@/components/common/NameText";
import { cn } from "@/lib/utils";
import { ClientName } from "@/components/common/ClientName";
import { useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ChevronDown, CheckCheck, CheckCircle2, Cog, Flag, ListChecks, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { setItemsMachines } from "@/api/orders";
import type { Machine } from "@/api/machines";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MachineParts, MachinePicker, machineIdsOf } from "@/components/production/MachinePicker";
import { Size } from "@/components/common/Size";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CsmTag } from "@/components/orders/CsmTag";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { OrderStageBadge } from "@/components/orders/StatusBadge";
import { storeLabel, storeSubLabel } from "@/lib/stores";
import { ProductionCompleteDialog, type CompleteRequest } from "./ProductionCompleteDialog";
import type { Order, OrderItem } from "@sb-oms/shared-types";
import { friendlyError } from "@/lib/friendly-error";

const errorText = (err: unknown) => friendlyError(err);
const isClosed = (o: Order) => o.status === "Completed" || o.status === "PaymentReceived";
/** Operators who started the line and have not finished it. */
const holders = (i: OrderItem) => (i.assignments ?? []).filter((a) => !a.completed);
/** On a machine, or already with an operator. A line sent back waits for a machine again. */
export const isPlaced = (i: OrderItem) => (i.assignments?.length ?? 0) > 0 || (!!i.machine_id && !i.returned_at);
const NONE: ReadonlySet<number> = new Set();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Which items an order shows: all, only those on a machine, or only those without one. */
type ItemView = "all" | "assigned" | "unassigned";
const ITEM_VIEWS: { key: ItemView; label: string }[] = [
  { key: "all", label: "All" },
  { key: "assigned", label: "On a machine" },
  { key: "unassigned", label: "No machine" },
];

/**
 * One order on the Assign Work page. Work goes to machines, never to a named operator (owner,
 * 2026-12-22): every operator on the machine sees the line, and it belongs to whoever completes it.
 * Pick a machine per item, or tick items (shift-click ticks a range) and pick for them all. An item
 * may be on several machines at once; it is finished when each of them is (2026-12-23).
 */
export function AssignOrderSection({
  order,
  machines,
  active,
  onActivate,
  picked,
  onPick,
  startOpen = true,
}: {
  order: Order;
  machines: Machine[];
  /** Only one order holds a selection at a time, so only one action bar shows. */
  active: boolean;
  onActivate: () => void;
  /** Ticked for "mark these orders complete" on the Assign Work page. */
  picked?: boolean;
  onPick?: (on: boolean) => void;
  /** Whether its items show before the person opens or folds it. */
  startOpen?: boolean;
}) {
  const queryClient = useQueryClient();
  /** Lines on a direct-install store (no printing, 2026-12-13) never go to an operator. */
  const directStoreIds = useMemo(
    () => new Set((order.stores ?? []).filter((s) => s.no_printing).map((s) => s.id)),
    [order.stores],
  );
  const items = useMemo(
    () => (order.items ?? []).filter((i) => !(i.order_store_id != null && directStoreIds.has(i.order_store_id))),
    [order.items, directStoreIds],
  );
  const directCount = (order.items ?? []).length - items.length;
  const closed = isClosed(order);
  const [view, setView] = useState<ItemView>("all");
  /** Null until the person opens or folds it themselves. */
  const [opened, setOpened] = useState<boolean | null>(null);
  const open = opened ?? startOpen;
  const visibleItems = useMemo(
    () =>
      view === "assigned"
        ? items.filter(isPlaced)
        : view === "unassigned"
          ? items.filter((i) => !isPlaced(i))
          : items,
    [items, view],
  );
  /** Finished items stay out of bulk actions, so a bulk save never reopens work. */
  const openItems = useMemo(() => (closed ? [] : items.filter((i) => !i.production_completed)), [closed, items]);
  /** What ticking can reach: open items in the current view. */
  const selectable = useMemo(
    () => (closed ? [] : visibleItems.filter((i) => !i.production_completed)),
    [closed, visibleItems],
  );
  const assigned = items.filter((i) => isPlaced(i) || i.production_completed);
  const done = assigned.filter((i) => i.production_completed).length;
  const openUnassigned = openItems.filter((i) => !isPlaced(i));
  /** Production is only marked while the order is Active, and flagged items wait for the admin. */
  const canComplete = order.status === "Active" && openItems.some((i) => !i.is_flagged);
  const [completing, setCompleting] = useState<{ request: CompleteRequest; what: string } | null>(null);

  const [ticked, setSelected] = useState<Set<number>>(new Set());
  const selected = active ? ticked : NONE;
  const [bulkMachines, setBulkMachines] = useState<number[]>([]);
  /** A line an operator already has, waiting for a yes before it is moved. */
  const [taking, setTaking] = useState<{ item: OrderItem; machineIds: number[] } | null>(null);
  const namesOf = (ids: number[] = []) => ids.map((id) => machines.find((m) => m.id === id)?.name ?? "the machine").join(" and ");
  const lastClicked = useRef<number | null>(null);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["machine-board"] });
  };

  const move = useMutation({
    mutationFn: (v: { itemIds: number[]; machineIds: number[]; release?: boolean }) =>
      setItemsMachines(order.id, v.itemIds, v.machineIds, v.release),
    onSuccess: (res, v) => {
      refresh();
      setSelected(new Set());
      setBulkMachines([]);
      setTaking(null);
      const left = [
        res.held > 0 ? `${plural(res.held, "item")} already with an operator stayed with them.` : "",
        res.finished > 0 ? `${plural(res.finished, "finished item")} left as they were.` : "",
      ].filter(Boolean);
      toast.success(
        res.updated === 0 ? "Nothing to change." : `${plural(res.updated, "item")} sent to ${namesOf(v.machineIds)}.`,
        { description: left.join(" ") || undefined },
      );
    },
    onError: (err) => toast.error("Not assigned", { description: errorText(err) }),
  });
  const busy = move.isPending;

  const pickMachines = (item: OrderItem, machineIds: number[]) => {
    // Machines that stay keep their operator, so only work being taken away is asked about.
    const now = machineIdsOf(item);
    const same = now.length === machineIds.length && machineIds.every((id) => now.includes(id));
    const loses = item.parts?.length
      ? item.parts.some((p) => p.started_at && !p.completed_at && !machineIds.includes(p.machine_id))
      : holders(item).length > 0 && !machineIds.includes(item.machine_id ?? -1);
    if (same) return;
    if (loses) setTaking({ item, machineIds });
    else move.mutate({ itemIds: [item.id!], machineIds });
  };

  /** Tick one item; with shift held, tick or untick everything since the last click. */
  const clickItem = (item: OrderItem, shift: boolean) => {
    const idx = selectable.findIndex((i) => i.id === item.id);
    const anchor = shift ? lastClicked.current : null;
    onActivate();
    setSelected((prev) => {
      // Ticks left in this order while another was active do not come back.
      const base = active ? prev : NONE;
      const next = new Set(base);
      const turnOn = !base.has(item.id!);
      const from = anchor != null ? Math.min(anchor, idx) : idx;
      const to = anchor != null ? Math.max(anchor, idx) : idx;
      for (const i of selectable.slice(from, to + 1)) {
        if (turnOn) next.add(i.id!);
        else next.delete(i.id!);
      }
      return next;
    });
    lastClicked.current = idx;
  };

  const selectOnly = (list: OrderItem[]) => {
    onActivate();
    setSelected(new Set(list.map((i) => i.id!)));
  };
  const allTicked = selectable.length > 0 && selectable.every((i) => selected.has(i.id!));
  const someTicked = selectable.some((i) => selected.has(i.id!));

  /** Media on the open items, for "select every Vinyl item". */
  const mediaGroups = useMemo(() => {
    const m = new Map<string, OrderItem[]>();
    for (const i of selectable) {
      const key = i.media.trim();
      m.set(key, [...(m.get(key) ?? []), i]);
    }
    return Array.from(m.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [selectable]);

  const rowCheckbox = (item: OrderItem) =>
    item.production_completed || closed ? null : (
      <Checkbox
        checked={selected.has(item.id!)}
        onClick={(e) => clickItem(item, e.shiftKey)}
        aria-label={`Select item ${item.s_no}, ${item.media}`}
        className="h-5 w-5 md:h-4 md:w-4"
      />
    );

  const statusFor = (item: OrderItem) =>
    item.returned_reason && !isPlaced(item) && !item.production_completed ? (
      <span
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-orange-500/10 px-2 py-0.5 text-xs font-medium text-orange-700 dark:text-orange-300"
        title={`Sent back${item.returner ? ` by ${item.returner.name}` : ""}: ${item.returned_reason}`}
      >
        <Undo2 className="h-3 w-3" aria-hidden /> Sent back
      </span>
    ) : item.is_flagged ? (
      <span className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
        <Flag className="h-3 w-3" /> Flagged
      </span>
    ) : item.production_completed ? (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
        <CheckCircle2 className="h-3.5 w-3.5" /> Complete
      </span>
    ) : holders(item).length > 0 ? (
      <span className="text-xs font-medium text-primary">Being made</span>
    ) : isPlaced(item) ? (
      <span className="text-xs text-muted-foreground">Waiting in queue</span>
    ) : (
      <span className="text-xs text-muted-foreground">No machine</span>
    );

  const assignFor = (item: OrderItem) => (
    <>
      {/* A machine that sent the line back is not shown, so picking it again puts it back in its queue. */}
      <MachinePicker
        machines={machines}
        value={machineIdsOf(item)}
        onPick={(ids) => pickMachines(item, ids)}
        disabled={busy || closed || item.production_completed}
        label={`Machines for item ${item.s_no}, ${item.media}`}
      />
      <MachineParts parts={item.parts} className="mt-1" />
      {item.returned_reason && !item.production_completed && (
        <p className="mt-1 text-[11px] leading-snug text-orange-700 dark:text-orange-300">
          Sent back{item.returner ? ` by ${item.returner.name}` : ""}: {item.returned_reason}
        </p>
      )}
      {item.parts?.length ? null : (item.assignments?.length ?? 0) > 0 ? (
        <div className="mt-1 flex flex-wrap gap-1">
          {item.assignments!.map((a) => (
            <span
              key={a.id}
              className={`rounded px-1.5 py-0.5 text-[10px] ${a.completed ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}`}
            >
              {a.completed ? "Made by" : "With"} {a.user?.name ?? `#${a.user_id}`}
            </span>
          ))}
        </div>
      ) : (
        item.machine_assigned_at &&
        isPlaced(item) && (
          <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
            Since {format(new Date(item.machine_assigned_at), "dd MMM yyyy, h:mm a")}
          </p>
        )
      )}
    </>
  );

  return (
    <section className="surface-panel p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 sm:px-4">
        <div>
          <div className="flex items-center gap-2">
            {onPick && canComplete && (
              <Checkbox
                checked={!!picked}
                onCheckedChange={(v) => onPick(v === true)}
                aria-label={`Pick ${order.order_no} to mark complete`}
                className="h-5 w-5 md:h-4 md:w-4"
              />
            )}
            <h3 className="font-semibold">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpened(!open)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-md hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", !open && "-rotate-90")} aria-hidden />
                {order.order_no}
                <span className="sr-only">{open ? ", hide its items" : ", show its items"}</span>
              </button>
            </h3>
            <OrderStageBadge order={order} />
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <ClientName name={order.client_name} person={order.cash_name} /> · {storeLabel(order)}
            {storeSubLabel(order) ? ` (${storeSubLabel(order)})` : ""}
          </p>
          {directCount > 0 && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {directCount} line{directCount === 1 ? "" : "s"} on direct-install stores, not printed
            </p>
          )}
          {/* Whose order this is, so the team knows whom they are making it for. */}
          <CsmTag id={order.created_by} name={order.creator_name} withIcon labelled className="mt-1 text-xs" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Nothing to narrow while every item is on a machine, or none is. */}
          {open && (view !== "all" || (items.some(isPlaced) && items.some((i) => !isPlaced(i)))) && (
            <div className="flex rounded-md border p-0.5" role="group" aria-label={`Show items of ${order.order_no}`}>
              {ITEM_VIEWS.map((v) => (
                <button
                  key={v.key}
                  type="button"
                  aria-pressed={view === v.key}
                  onClick={() => {
                    setView(v.key);
                    setSelected(new Set());
                  }}
                  className={
                    view === v.key
                      ? "h-7 rounded bg-primary/10 px-2.5 text-xs font-medium text-primary"
                      : "h-7 rounded px-2.5 text-xs text-muted-foreground hover:bg-muted/60"
                  }
                >
                  {v.label}
                </button>
              ))}
            </div>
          )}
          {open && canComplete && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              disabled={busy}
              onClick={() => setCompleting({ request: [{ order_id: order.id }], what: order.order_no })}
            >
              <CheckCheck className="mr-1 h-3.5 w-3.5" aria-hidden /> Mark order complete
            </Button>
          )}
          {open && selectable.length > 0 && (
            <SelectMenu
              all={selectable}
              unassigned={openUnassigned}
              mediaGroups={mediaGroups}
              onPick={selectOnly}
            />
          )}
          <span className="text-xs font-medium tabular-nums text-muted-foreground">
            {items.length} {items.length === 1 ? "item" : "items"}
            {openUnassigned.length > 0 && <span className="text-orange-700 dark:text-orange-300"> · {openUnassigned.length} with no machine</span>}
            {assigned.length > 0 && ` · ${done} of ${assigned.length} made`}
          </span>
        </div>
      </div>

      {open && (
      <div className="border-t">
      {/* Phones: one row per item instead of a seven-column table per order. */}
      {visibleItems.length === 0 && (
        <p className="p-6 text-center text-sm text-muted-foreground">
          {view === "assigned" ? "No item on this order is on a machine yet." : "Every item on this order is on a machine."}
        </p>
      )}
      <ul className="divide-y md:hidden">
        {visibleItems.map((item) => (
          <li key={item.id} className="grid grid-cols-[auto_1fr] gap-x-3 p-4 text-sm">
            <div className="w-5 pt-0.5">{rowCheckbox(item)}</div>
            <div className="grid min-w-0 gap-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-muted-foreground">{item.s_no}. </span>
                  <span className="font-medium"><NameText>{item.media}</NameText></span>
                  <div className="text-xs tabular-nums text-muted-foreground">
                    <Size w={item.width_inches} h={item.height_inches} unit="in" /> · Qty {item.qty} ·{" "}
                    {(item.total_sft || 0).toFixed(2)} sft
                  </div>
                </div>
                <div className="shrink-0">{statusFor(item)}</div>
              </div>
              <div>{assignFor(item)}</div>
            </div>
          </li>
        ))}
      </ul>
      <div className={visibleItems.length === 0 ? "hidden" : "hidden md:block"}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                {selectable.length > 0 && (
                  <Checkbox
                    checked={allTicked ? true : someTicked ? "indeterminate" : false}
                    onCheckedChange={() =>
                      allTicked ? setSelected(new Set()) : selectOnly(selectable)
                    }
                    aria-label="Select every open item"
                  />
                )}
              </TableHead>
              <TableHead className="w-12 text-center">#</TableHead>
              <TableHead>Media</TableHead>
              <TableHead className="text-right">Size (in)</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Total Sft</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-56">Machine</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleItems.map((item) => (
              <TableRow key={item.id} data-state={selected.has(item.id!) ? "selected" : undefined}>
                <TableCell>{rowCheckbox(item)}</TableCell>
                <TableCell className="text-center text-muted-foreground">{item.s_no}</TableCell>
                <TableCell className="font-medium"><NameText>{item.media}</NameText></TableCell>
                <TableCell className="text-right">
                  <Size w={item.width_inches} h={item.height_inches} />
                </TableCell>
                <TableCell className="text-right">{item.qty}</TableCell>
                <TableCell className="text-right">{(item.total_sft || 0).toFixed(2)}</TableCell>
                <TableCell>{statusFor(item)}</TableCell>
                <TableCell>{assignFor(item)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      </div>
      )}

      {selected.size > 0 && (
        <div
          role="region"
          aria-label={`Pick a machine for ${plural(selected.size, "selected item")}`}
          // Fixed, not sticky: the page scrolls the document, and main (overflow-y-auto) would
          // otherwise be the sticky container, so the bar would sit below the last row.
          className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-5xl flex-wrap items-center gap-2 rounded-xl border bg-popover p-2.5 shadow-lg md:left-6 md:right-6 lg:left-[calc(18rem+2rem)] lg:right-8"
        >
          <span className="w-full px-1 text-sm font-medium sm:w-auto">
            {order.order_no}: {plural(selected.size, "item")} selected
          </span>
          <MachinePicker
            machines={machines}
            value={bulkMachines}
            onPick={setBulkMachines}
            label="Machines for the selected items"
            className="h-9 w-full sm:w-56 md:h-9"
          />
          <div className="ml-auto flex items-center gap-1.5">
            {order.status === "Active" && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  setCompleting({
                    request: [{ order_id: order.id, item_ids: Array.from(selected) }],
                    what: `${plural(selected.size, "item")} on ${order.order_no}`,
                  })
                }
                title="Mark the selected items as produced"
              >
                <CheckCheck className="mr-1 h-3.5 w-3.5" aria-hidden /> Mark complete
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy || bulkMachines.length === 0}
              onClick={() => move.mutate({ itemIds: Array.from(selected), machineIds: bulkMachines })}
              title="Items an operator already has stay with them"
            >
              <Cog className="mr-1 h-3.5 w-3.5" aria-hidden /> Assign to machine
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              onClick={() => {
                setSelected(new Set());
                setBulkMachines([]);
              }}
              aria-label="Clear selection"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
      {/* Room to scroll the last rows out from under the bar. */}
      {selected.size > 0 && <div className="h-28 md:h-20" aria-hidden />}
      <TakeBackDialog
        taking={taking}
        machine={namesOf(taking?.machineIds)}
        busy={busy}
        onClose={() => setTaking(null)}
        onMove={() => taking && move.mutate({ itemIds: [taking.item.id!], machineIds: taking.machineIds, release: true })}
      />
      <ProductionCompleteDialog
        request={completing?.request ?? null}
        what={completing?.what ?? ""}
        onClose={() => setCompleting(null)}
        onDone={() => {
          setSelected(new Set());
          setBulkMachines([]);
        }}
      />
    </section>
  );
}

/** Quick ways to tick many items: every open item, only unassigned, or one media. */
function SelectMenu({
  all,
  unassigned,
  mediaGroups,
  onPick,
}: {
  all: OrderItem[];
  unassigned: OrderItem[];
  mediaGroups: [string, OrderItem[]][];
  onPick: (items: OrderItem[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const row = (label: string, list: OrderItem[]) => (
    <button
      key={label}
      type="button"
      onClick={() => {
        onPick(list);
        setOpen(false);
      }}
      disabled={list.length === 0}
      className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50"
    >
      <span className="truncate">{label}</span>
      <span className="text-xs tabular-nums text-muted-foreground">{list.length}</span>
    </button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 text-xs">
          <ListChecks className="mr-1.5 h-3.5 w-3.5" /> Select
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5">
        {row("All open items", all)}
        {row("With no machine", unassigned)}
        {mediaGroups.length > 1 && (
          <>
            <div className="mx-2 my-1 border-t" />
            <p className="px-2 pb-1 text-[11px] uppercase tracking-wider text-muted-foreground">
              By media
            </p>
            <div className="max-h-56 overflow-y-auto">
              {mediaGroups.map(([media, list]) => row(media, list))}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Moving a line an operator has takes it from them, so it is asked first. */
function TakeBackDialog({
  taking,
  machine,
  busy,
  onClose,
  onMove,
}: {
  taking: { item: OrderItem; machineIds: number[] } | null;
  machine?: string;
  busy: boolean;
  onClose: () => void;
  onMove: () => void;
}) {
  const names = taking ? holders(taking.item).map((a) => a.user?.name ?? `#${a.user_id}`).join(", ") : "";
  return (
    <Dialog open={!!taking} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Take this item from {names}?</DialogTitle>
          <DialogDescription>
            Item {taking?.item.s_no}, <NameText>{taking?.item.media}</NameText>. It leaves {names} and waits in the {machine} queue for any
            operator on that machine.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={onMove} disabled={busy}>
            Move to {machine}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
