import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ClipboardList, Search } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { fetchClientOrder, fetchClientOrders, type ClientOrder } from "@/api/clientPortal";

const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const day = (d: string) =>
  new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const done = (stage: string) => stage === "Installed" || stage === "Completed";

export const NoClient = () => (
  <EmptyState
    icon={ClipboardList}
    title="No client linked"
    description="Ask Sai Balaji Digitals to link this login to your company."
  />
);

/** The client's orders, searched and paged. `only` keeps to the open ones; `open` shows one order first. */
export function ClientOrdersList({ only, open }: { only?: "open"; open?: number }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<"all" | "open" | "done">("all");
  const [page, setPage] = useState(1);
  const show = only ?? picked;
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["client-portal", "orders", page, q, show],
    queryFn: () => fetchClientOrders(page, q, show),
    placeholderData: (old) => old,
    refetchInterval: 120_000,
  });
  const one = useQuery({
    queryKey: ["client-portal", "order", open],
    queryFn: () => fetchClientOrder(open!),
    enabled: !!open,
  });
  if (isLoading) return <LoadingState label="Loading your orders…" />;
  if (!data)
    return <ErrorState title="Couldn't load your orders" error={isError ? error : undefined} onRetry={() => refetch()} />;
  if (!data.client) return <NoClient />;
  const orders = data.orders.filter((o) => o.id !== one.data?.id);

  return (
    <div className="space-y-3">
      {one.data && <OrderCard key={`open-${one.data.id}`} order={one.data} startOpen />}
      {one.isError && <p className="text-sm text-destructive">That order could not be opened.</p>}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
          <Input
            className="pl-8"
            placeholder="Order no., PO or store"
            aria-label="Search your orders"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        {!only && (
          <div className="flex gap-1 rounded-md border p-1 text-sm">
            {(["all", "open", "done"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={show === k}
                onClick={() => {
                  setPicked(k);
                  setPage(1);
                }}
                className={cn("flex-1 rounded px-3 py-1", show === k ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
              >
                {k === "all" ? "All" : k === "open" ? "In progress" : "Installed"}
              </button>
            ))}
          </div>
        )}
      </div>
      {orders.length === 0 && !one.data ? (
        <EmptyState
          icon={ClipboardList}
          title="No orders here"
          description={q ? "Nothing matches the search." : only ? "Nothing is in progress right now." : "Your orders show here once placed."}
        />
      ) : (
        <div className="space-y-2">
          {orders.map((o) => (
            <OrderCard key={o.id} order={o} />
          ))}
        </div>
      )}
      {(data.pages > 1 || page > 1) && (
        <div className="flex items-center justify-between text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          Page {page} of {data.pages}
          <Button size="sm" variant="outline" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

export function OrderCard({ order: o, startOpen = false }: { order: ClientOrder; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div className="surface-panel overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start gap-3 p-3 text-left hover:bg-muted/40"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold">{o.order_no}</span>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-xs font-medium",
                done(o.stage)
                  ? "bg-emerald-500/15 text-emerald-700"
                  : "bg-amber-500/15 text-amber-700",
              )}
            >
              {o.stage}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[
              day(o.date),
              o.po_number ? `PO ${o.po_number}` : "",
              plural(o.store_count, "store"),
              plural(o.line_count, "line"),
              `${num(o.total_sft)} sft`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 transition", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-3 border-t bg-muted/20 p-3">
          {o.stores.map((st) => (
            <div key={st.id}>
              <p className="text-sm font-medium">
                {st.s_no}. {st.store_name}{" "}
                <span className="font-normal text-muted-foreground">· <NameText>{st.location}</NameText></span>
                {st.installed_at && (
                  <span className="ml-2 text-xs text-emerald-700">
                    Installed {day(st.installed_at)}
                  </span>
                )}
              </p>
              <ul className="mt-1 divide-y rounded-md border bg-background">
                {st.items.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate"><NameText>{i.media}</NameText></p>
                      <p className="text-xs text-muted-foreground">
                        <Size w={i.width_in} h={i.height_in} unit="in" /> × {num(i.qty)} ={" "}
                        {num(i.total_sft)} sft{i.po_number ? ` · PO ${i.po_number}` : ""}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-medium">{i.stage}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
