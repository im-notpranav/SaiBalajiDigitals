import { ClientName, useShortClient } from "@/components/common/ClientName";
import { ClearColumnFilters, useColumnFilters } from "@/components/common/ColumnFilter";
import { BranchTag } from "@/components/orders/BranchTag";
import { CsmTag } from "@/components/orders/CsmTag";
import { useMemo, type ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { OrderStageBadge } from "@/components/orders/StatusBadge";
import { WarrantyOpenTag } from "@/components/orders/RedoTag";
import { BillTags } from "@/components/billing/BillTags";
import { STAGE_ORDER, STAGE_STYLES, orderStage } from "@/lib/order-stage";
import { inr } from "@/lib/format";
import type { Order } from "@sb-oms/shared-types";
import { format, formatDistanceToNow } from "date-fns";
import { NotebookPen, PackageSearch } from "lucide-react";
import { SortableHead, useSortableTable } from "@/hooks/useSortableTable";
import { storeLabel, storeSubLabel } from "@/lib/stores";
import { EmptyState, ErrorState, LoadingState, TableStateRow } from "@/components/layout/PageStates";
import { useRowLink, type RowLinkTarget } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";
import { carriedFyTag } from "@/lib/fy";

interface OrdersTableProps {
  orders: Order[];
  showCreator?: boolean;
  showAmount?: boolean;
  action?: (o: Order) => ReactNode;
  /** Where a click anywhere on the order's row or card goes; null leaves that row inert. */
  rowLink?: (o: Order) => RowLinkTarget | null;
  /** The list is still loading; shown in place of the rows. */
  loading?: boolean;
  /** The list failed to load; shown in place of the rows, with a retry. */
  error?: unknown;
  onRetry?: () => void;
  emptyText?: string;
  /** What an allotted, not-yet-filled order says where its store would be. */
  waitingLabel?: string;
  /** A filter on every column, over the orders on this page. */
  columnFilters?: boolean;
  /** Tick boxes on each row, for acting on many orders at once. */
  selection?: {
    selected: ReadonlySet<number>;
    onChange: (next: Set<number>) => void;
    /** Rows that can't be ticked show no box. */
    canSelect?: (o: Order) => boolean;
  };
}

const isClosed = (o: Order) => o.status === "Completed" || o.status === "PaymentReceived";

const created = (o: Order) =>
  o.created_at ? formatDistanceToNow(new Date(o.created_at), { addSuffix: true }) : "—";

/** Allotted by an admin and not filled yet: no stores and no items (the API's ?waiting=1). */
const isWaitingForCsm = (o: Pick<Order, "store_count" | "stores" | "items" | "cancelled_at">) =>
  !o.cancelled_at && (o.store_count ?? o.stores?.length ?? 0) === 0 && (o.items?.length ?? 0) === 0;

/** A green notes marker beside the order number when the order's notes thread has entries. */
/** "FY 25-26" on an open order carried in from an earlier financial year (change list 2026-12-12, B4). */
function FyTag({ orderNo }: { orderNo: string }) {
  const tag = carriedFyTag(orderNo);
  if (!tag) return null;
  return (
    <span
      className="ml-1.5 inline-flex items-center rounded-full bg-amber-500/15 px-1.5 py-px align-middle font-sans text-[10px] font-semibold text-amber-700 dark:text-amber-300"
      title={`Carried over from ${tag}`}
    >
      {tag}
    </span>
  );
}

function NotesDot({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <span
      className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-px align-middle font-sans text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
      title={`${count} ${count === 1 ? "note" : "notes"} on this order`}
    >
      <NotebookPen className="h-2.5 w-2.5" aria-hidden />
      {count}
      <span className="sr-only"> {count === 1 ? "note" : "notes"}</span>
    </span>
  );
}

/** Sits in the store's place, so a waiting row is no taller than any other. */
function WaitingBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" aria-hidden />
      {label}
    </span>
  );
}

export function OrdersTable({
  orders,
  showCreator,
  showAmount = true,
  action,
  rowLink,
  loading,
  error,
  onRetry,
  emptyText = "No orders match your filters.",
  waitingLabel = "Waiting for CSM",
  selection,
  columnFilters = false,
}: OrdersTableProps) {
  const short = useShortClient();
  const cols = useColumnFilters(orders, {
    order_no: (o) => o.order_no,
    client_name: (o) => short(o.client_name, o.cash_name),
    store: (o) => (isWaitingForCsm(o) ? waitingLabel : storeLabel(o)),
    creator_name: (o) => o.creator_name ?? "",
    items: { number: (o) => o.items.length },
    total_amount: { number: (o) => Number(o.total_amount ?? 0), unit: "₹" },
    status: (o) => (o.cancelled_at ? "Cancelled" : STAGE_STYLES[orderStage(o)]?.label ?? o.status),
    created_at: { date: (o) => o.created_at },
  }, { sortable: false });
  const filterFor = (key: string, label: string) => (columnFilters ? cols.filter(key, label) : null);
  const { sorted: rows, sortKey, sortDir, toggleSort } = useSortableTable(
    cols.filtered,
    "created_at",
    (o, key) => {
      if (key === "created_at") return o.created_at ? new Date(o.created_at) : new Date(0);
      if (key === "total_amount") return o.total_amount ?? 0;
      if (key === "order_no") return o.order_no;
      if (key === "client_name") return o.cash_name ?? o.client_name;
      if (key === "store") return storeLabel(o);
      if (key === "status") return STAGE_ORDER.indexOf(orderStage(o));
      if (key === "creator_name") return o.creator_name ?? "";
      if (key === "items") return o.items.length;
      return "";
    },
  );

  // By date, pending orders come before completed ones, as the API pages them (owner, 2026-12-24).
  // Any other column the person sorts by is left as they asked.
  const sorted = useMemo(
    () => (!sortKey || sortKey === "created_at" ? [...rows].sort((a, b) => Number(isClosed(a)) - Number(isClosed(b))) : rows),
    [rows, sortKey],
  );

  const linkProps = useRowLink();
  const rowProps = (o: Order, className?: string) => {
    const { className: linkClass, ...handlers } = linkProps(rowLink?.(o));
    return { ...handlers, className: cn(className, linkClass) };
  };

  const colSpan = (showCreator ? 1 : 0) + (showAmount ? 1 : 0) + 6 + (action ? 1 : 0) + (selection ? 1 : 0);

  const canTick = (o: Order) => !!selection && (selection.canSelect?.(o) ?? true);
  const tickable = selection ? sorted.filter(canTick) : [];
  const tickedCount = tickable.filter((o) => selection!.selected.has(o.id)).length;
  const allTicked = tickable.length > 0 && tickedCount === tickable.length;
  const toggle = (id: number) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selection.onChange(next);
  };
  const tickBox = (o: Order) =>
    canTick(o) ? (
      <Checkbox
        checked={selection!.selected.has(o.id)}
        onCheckedChange={() => toggle(o.id)}
        aria-label={`Select ${o.order_no}`}
        className="h-5 w-5 md:h-4 md:w-4"
      />
    ) : null;
  const failed = !loading && !!error && orders.length === 0;
  const empty = !loading && !failed && sorted.length === 0;

  return (
    <>
      {/* Phones get one card per order: nine columns don't fit 375px, and a sideways-
          scrolling table hides the status and actions off the edge. */}
      <div className="md:hidden">
        {loading ? (
          <LoadingState label="Loading orders…" />
        ) : failed ? (
          <ErrorState title="Couldn't load orders" error={error} onRetry={onRetry} />
        ) : empty ? (
          <EmptyState icon={PackageSearch} title={emptyText} />
        ) : (
          <ul className="grid gap-3">
            {sorted.map((o) => (
              <li key={o.id} {...rowProps(o, "surface-panel grid gap-2 p-4")}>
                <div className="flex items-start justify-between gap-2">
                  {selection && <div className="w-5 shrink-0 pt-0.5">{tickBox(o)}</div>}
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm font-semibold text-primary">{o.order_no}<NotesDot count={o.notes_count} /><BranchTag of={o} /><FyTag orderNo={o.order_no} /></div>
                    {!showCreator && <CsmTag id={o.created_by} name={o.creator_name} compact />}
                    <div className="truncate font-medium"><ClientName name={o.client_name} person={o.cash_name} /></div>
                  </div>
                  <div className="grid shrink-0 justify-items-end gap-1">
                    <OrderStageBadge order={o} />
                    <WarrantyOpenTag order={o} />
                    <BillTags of={o} className="flex-col items-end" />
                  </div>
                </div>
                <div className="text-sm text-muted-foreground">
                  {isWaitingForCsm(o) ? (
                    <WaitingBadge label={waitingLabel} />
                  ) : (
                    <>
                      {storeLabel(o)}
                      {storeSubLabel(o) && <span className="text-xs"> · {storeSubLabel(o)}</span>}
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    {o.items.length} item{o.items.length === 1 ? "" : "s"}
                  </span>
                  {showAmount && (
                    <span className="font-semibold text-foreground tabular-nums">
                      {inr(o.total_amount ?? 0)}
                    </span>
                  )}
                  {showCreator && o.creator_name && <span>CSM {o.creator_name}</span>}
                  <span>{created(o)}</span>
                </div>
                {action?.(o) && <div className="-mx-1 border-t pt-2">{action(o)}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {cols.active > 0 && (
        <div className="mb-2 hidden justify-end md:flex">
          <ClearColumnFilters active={cols.active} onClear={cols.clear} />
        </div>
      )}
      <div className="surface-panel hidden overflow-hidden md:block">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                {selection && (
                  <TableHead className="w-10">
                    {tickable.length > 0 && (
                      <Checkbox
                        checked={allTicked ? true : tickedCount > 0 ? "indeterminate" : false}
                        onCheckedChange={() => selection.onChange(allTicked ? new Set() : new Set(tickable.map((o) => o.id)))}
                        aria-label="Select every order shown"
                      />
                    )}
                  </TableHead>
                )}
                <TableHead className="w-[130px]">
                  <span className="inline-flex items-center"><SortableHead label="Order #" column="order_no" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("order_no", "Order #")}</span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center"><SortableHead label="Client" column="client_name" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("client_name", "Client")}</span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center"><SortableHead label="Store" column="store" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("store", "Store")}</span>
                </TableHead>
                {showCreator && (
                  <TableHead>
                    <span className="inline-flex items-center"><SortableHead label="CSM" column="creator_name" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("creator_name", "CSM")}</span>
                  </TableHead>
                )}
                <TableHead>
                  <span className="inline-flex items-center"><SortableHead label="Items" column="items" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("items", "Items")}</span>
                </TableHead>
                {showAmount && (
                  <TableHead className="text-right">
                    <span className="inline-flex items-center justify-end"><SortableHead label="Total" column="total_amount" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("total_amount", "Total")}</span>
                  </TableHead>
                )}
                <TableHead>
                  <span className="inline-flex items-center"><SortableHead label="Stage" column="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("status", "Stage")}</span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center"><SortableHead label="Created" column="created_at" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />{filterFor("created_at", "Created")}</span>
                </TableHead>
                {action && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {(loading || failed || empty) && (
                <TableStateRow
                  colSpan={colSpan}
                  loading={loading}
                  loadingLabel="Loading orders…"
                  error={failed ? error : undefined}
                  onRetry={onRetry}
                  empty={{ icon: PackageSearch, title: emptyText }}
                />
              )}
              {!loading &&
                sorted.map((o) => (
                  <TableRow
                    key={o.id}
                    data-state={selection?.selected.has(o.id) ? "selected" : undefined}
                    {...rowProps(o, "group")}
                  >
                    {selection && <TableCell>{tickBox(o)}</TableCell>}
                    <TableCell className="whitespace-nowrap">
                      <span className="block font-mono text-xs font-semibold text-primary">{o.order_no}<NotesDot count={o.notes_count} /><FyTag orderNo={o.order_no} /></span>
                      <BranchTag of={o} className="ml-0 mr-1.5" />
                      {!showCreator && <CsmTag id={o.created_by} name={o.creator_name} compact />}
                    </TableCell>
                    <TableCell className="font-medium"><ClientName name={o.client_name} person={o.cash_name} /></TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {isWaitingForCsm(o) ? (
                        <WaitingBadge label={waitingLabel} />
                      ) : (
                        <>
                          <div>{storeLabel(o)}</div>
                          {storeSubLabel(o) && (
                            <div className="line-clamp-1 text-xs text-muted-foreground" title={storeSubLabel(o) ?? undefined}>{storeSubLabel(o)}</div>
                          )}
                        </>
                      )}
                    </TableCell>
                    {showCreator && <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{o.creator_name}</TableCell>}
                    <TableCell className="text-sm tabular-nums text-muted-foreground">{o.items.length}</TableCell>
                    {showAmount && (
                      <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">{inr(o.total_amount ?? 0)}</TableCell>
                    )}
                    <TableCell>
                      <div className="flex w-max flex-col items-start gap-1">
                        <OrderStageBadge order={o} />
                        <WarrantyOpenTag order={o} />
                        <BillTags of={o} className="flex-col" />
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{created(o)}</TableCell>
                    {action ? (
                      <TableCell className="text-right">{action(o)}</TableCell>
                    ) : null}
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </>
  );
}
