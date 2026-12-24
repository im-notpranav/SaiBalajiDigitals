import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { CalendarClock, Search, X } from "lucide-react";
import type { Order, OrderItem } from "@sb-oms/shared-types";
import { fetchOrders } from "@/api/orders";
import { LATE_AFTER_DAYS, ageDays, ageTone, fetchMyMachineQueue } from "@/api/machines";
import { useShortClient } from "@/components/common/ClientName";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** What the operator's queue, dashboard and order page share: their orders, search, and ages. */

const PAGE = 200;

/** Every active order with work assigned to this operator, however many pages that takes. */
async function fetchMyOrders(): Promise<Order[]> {
  const first = await fetchOrders({ status: "Active", limit: PAGE });
  const pages = Math.ceil((Number(first.pagination.total) || 0) / PAGE);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) => fetchOrders({ status: "Active", limit: PAGE, page: i + 2 })),
  );
  return [first, ...rest].flatMap((r) => r.orders as Order[]);
}

export const useMyOrders = () => useQuery({ queryKey: ["orders", "mine"], queryFn: fetchMyOrders });

/** "Mine" is this person's own assignment, which can finish before the item as a whole does. */
export const isMineDone = (item: OrderItem) => item.my_assignment_completed ?? item.production_completed ?? false;

/** How many of an order's lines this operator still has to finish. */
export const mineLeft = (order: Order) => (order.items ?? []).filter((i) => !isMineDone(i)).length;

/** Orders with work left first, then the finished ones; each part keeps the order it came in. */
export const pendingFirst = (orders: Order[]) => [...orders].sort((a, b) => Number(mineLeft(b) > 0) - Number(mineLeft(a) > 0));

/** When this item was given to this operator. */
export function assignedAt(item: OrderItem, userId: number | undefined): string | null {
  const mine = ((item as any).assignments ?? []).find((a: any) => a.user_id === userId);
  return mine?.assigned_at ?? null;
}

/** When the first of an order's items was given to this operator. */
export function orderAssignedAt(order: Order, userId: number | undefined): string | null {
  const all = (order.items ?? []).map((i) => assignedAt(i, userId)).filter((x): x is string => !!x);
  return all.sort()[0] ?? null;
}

export function AssignedAt({ at, className }: { at: string | null; className?: string }) {
  if (!at) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden />
      Assigned {format(new Date(at), "dd MMM yyyy, h:mm a")}
    </span>
  );
}

/** The order's age in its colour: green up to 5 days, orange 6 to 10, red from 11. */
export function AgeBadge({ date }: { date: string | Date | null | undefined }) {
  if (!date) return null;
  const days = ageDays(String(date));
  return (
    <span className={cn("shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", ageTone(days))}>
      {days} {days === 1 ? "day" : "days"}
      {days > LATE_AFTER_DAYS && " · Over TAT"}
    </span>
  );
}

/** A coloured edge for an unfinished order past its limit. */
export function lateEdge(date: string | Date | null | undefined, finished: boolean) {
  if (!date || finished) return "";
  const days = ageDays(String(date));
  if (days <= LATE_AFTER_DAYS) return "";
  return days <= 10 ? "border-l-4 border-l-orange-500" : "border-l-4 border-l-red-500";
}

export type AgeFilter = "all" | "ontime" | "orange" | "red";

export function ageMatches(filter: AgeFilter, date: string | Date | null | undefined) {
  if (filter === "all") return true;
  if (!date) return false;
  const days = ageDays(String(date));
  return filter === "ontime" ? days <= LATE_AFTER_DAYS : filter === "orange" ? days > LATE_AFTER_DAYS && days <= 10 : days > 10;
}

/** True when the order, its client (full or short name), a store or one of its media has the text. */
export function orderMatches(order: Order, q: string, short: (name: string) => string) {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const o = order as any;
  return [
    order.order_no,
    order.client_name,
    short(order.client_name),
    order.creator_name,
    o.store_name,
    o.location,
    ...(o.stores ?? []).flatMap((s: any) => [s.store_name, s.location]),
    ...(order.items ?? []).map((i) => i.media),
  ].some((v) => String(v ?? "").toLowerCase().includes(needle));
}

export interface WorkFilters {
  q: string;
  media: string;
  age: AgeFilter;
  client: string;
  csm: string;
}
export const NO_FILTERS: WorkFilters = { q: "", media: "all", age: "all", client: "all", csm: "all" };
export const anyFilter = (f: WorkFilters) => f.q.trim() !== "" || f.media !== "all" || f.age !== "all" || f.client !== "all" || f.csm !== "all";

/** The client and CSM filters, the same for an order and for a line in the machine queue. */
export const whoMatches = (f: WorkFilters, o: { client_name: string; creator_name?: string | null }) =>
  (f.client === "all" || o.client_name === f.client) && (f.csm === "all" || o.creator_name === f.csm);

const uniqueSorted = (list: (string | null | undefined)[]) =>
  [...new Set(list.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));

/** Search, client, CSM, media and age, above the operator's lists and their machines' queue. */
export function WorkFilterBar({
  value,
  onChange,
  orders,
  withQueue = true,
  label = "Search my orders",
}: {
  value: WorkFilters;
  onChange: (v: WorkFilters) => void;
  orders: Order[];
  /** Offer what waits on this person's machines as well as what is theirs. */
  withQueue?: boolean;
  label?: string;
}) {
  const short = useShortClient();
  // The same query as the queue panel below, so what waits on a machine can be filtered too.
  const { data: queue } = useQuery({ queryKey: ["machine-queue"], queryFn: fetchMyMachineQueue, refetchInterval: 30_000, enabled: withQueue });
  const lines = (withQueue && queue?.lines) || [];
  const media = uniqueSorted([...orders.flatMap((o) => (o.items ?? []).map((i) => i.media as string)), ...lines.map((l) => l.media)]);
  const clients = uniqueSorted([...orders.map((o) => o.client_name), ...lines.map((l) => l.order.client_name)]);
  const csms = uniqueSorted([...orders.map((o) => o.creator_name), ...lines.map((l) => l.order.creator_name)]);
  const pick = (key: "client" | "csm", every: string, label: string, list: string[], show: (v: string) => string) => (
    <Select value={value[key]} onValueChange={(v) => onChange({ ...value, [key]: v })}>
      <SelectTrigger className="w-full sm:w-44" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{every}</SelectItem>
        {list.map((v) => (
          <SelectItem key={v} value={v}>
            {show(v)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const any = anyFilter(value);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <div className="relative min-w-[14rem] flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          value={value.q}
          onChange={(e) => onChange({ ...value, q: e.target.value })}
          placeholder="Search order no, client, CSM, store or media"
          aria-label={label}
          className="pl-9"
        />
      </div>
      <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
      {pick("client", "Every client", "Client", clients, short)}
      {pick("csm", "Every CSM", "CSM", csms, (v) => v)}
      <Select value={value.media} onValueChange={(v) => onChange({ ...value, media: v })}>
        <SelectTrigger className="w-full sm:w-44" aria-label="Media">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Every media</SelectItem>
          {media.map((m) => (
            <SelectItem key={m} value={m}>
              {m}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={value.age} onValueChange={(v) => onChange({ ...value, age: v as AgeFilter })}>
        <SelectTrigger className="w-full sm:w-44" aria-label="Order age">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Any age</SelectItem>
          <SelectItem value="ontime">Within TAT (0–5 days)</SelectItem>
          <SelectItem value="orange">Over TAT (6–10 days)</SelectItem>
          <SelectItem value="red">Over TAT (11+ days)</SelectItem>
        </SelectContent>
      </Select>
      </div>
      {any && (
        <Button variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>
          <X className="mr-1 h-4 w-4" aria-hidden /> Clear
        </Button>
      )}
    </div>
  );
}
