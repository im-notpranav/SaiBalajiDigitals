import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ClipboardList, MapPin, Search } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { fetchClientOrder, fetchClientOrders, type ClientOrder, type ClientPhoto } from "@/api/clientPortal";
import { clientPhotoUrl } from "@/api/orderClient";
import { KIND_LABEL, KINDS, Thumb } from "@/components/photos/PhotoBits";
import { OrderRating, Stars } from "./Rating";

const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const day = (d: string) =>
  new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const done = (stage: string) => stage === "Installed" || stage === "Completed" || stage === "Cancelled";

export const NoClient = () => (
  <EmptyState
    icon={ClipboardList}
    title="No client linked"
    description="Ask Sai Balaji Digitals to link this login to your company."
  />
);

/** The client's orders, searched and paged. `only` keeps to the pending or the completed ones; `open` shows one order first. */
export function ClientOrdersList({ only, open }: { only?: "open" | "done"; open?: number }) {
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
            placeholder="Order no., PO, store or work"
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
                {k === "all" ? "All" : k === "open" ? "Pending" : "Completed"}
              </button>
            ))}
          </div>
        )}
      </div>
      {orders.length === 0 && !one.data ? (
        <EmptyState
          icon={ClipboardList}
          title="No orders here"
          description={q ? "Nothing matches the search." : only === "open" ? "No order is pending right now." : only ? "An order shows here once every store is installed." : "Your orders show here once placed."}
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

/** How many lines are at each stage, the furthest behind first: "2 Received · 1 Printing". */
const STAGES = ["Received", "Printing", "Printed, to be fitted", "Installed"];
const stageLine = (o: ClientOrder) => {
  const lines = o.stores.flatMap((s) => s.items);
  return STAGES.map((stage) => ({ stage, n: lines.filter((i) => i.stage === stage).length }))
    .filter((x) => x.n)
    .map((x) => `${x.n} ${x.stage}`)
    .join(" · ");
};

/** Before beside after, so the change is seen at a glance. */
function BeforeAfter({ order, photos, name, recce }: { order: number; photos: ClientPhoto[]; name: string; recce?: boolean }) {
  if (!photos.length) return null;
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      {KINDS.map((kind) => {
        const list = photos.filter((p) => p.kind === kind);
        return list.length ? (
          <div key={kind}>
            <p className="mb-1 text-xs font-medium text-muted-foreground">{KIND_LABEL[kind]}</p>
            <ul className="flex flex-wrap gap-2">
              {list.map((p) => (
                <Thumb key={p.id} src={clientPhotoUrl(order, p.id, recce)} alt={`${KIND_LABEL[kind]}, ${name}`} />
              ))}
            </ul>
          </div>
        ) : null;
      })}
    </div>
  );
}

export function OrderCard({ order: o, startOpen = false }: { order: ClientOrder; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const first = o.stores[0];
  const stages = done(o.stage) ? "" : stageLine(o);
  const news = o.updates[0];
  const photos = [...o.stores, ...o.recce_photos].reduce((n, s) => n + s.photos.length, 0);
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
                o.stage === "Cancelled"
                  ? "bg-destructive/10 text-destructive"
                  : done(o.stage)
                  ? "bg-emerald-500/15 text-emerald-700"
                  : "bg-amber-500/15 text-amber-700",
              )}
            >
              {o.stage}
            </span>
          </div>
          {first && (
            <p className="mt-1 flex items-start gap-1 text-sm font-medium">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-orange" aria-hidden />
              <span className="min-w-0 break-words">
                {first.store_name}, {first.location}
                {o.stores.length > 1 && <span className="font-normal text-muted-foreground"> +{o.stores.length - 1} more</span>}
              </span>
            </p>
          )}
          {o.work_details && (
            <p className={cn("mt-1 whitespace-pre-line break-words text-sm", !open && "line-clamp-2")}>
              <span className="text-muted-foreground">Work: </span>
              {o.work_details}
            </p>
          )}
          {news && !open && (
            <p className="mt-1 line-clamp-2 break-words text-sm">
              <span className="font-medium text-primary">Update: </span>
              <span className="as-typed">{news.body}</span>
            </p>
          )}
          {stages && <p className="mt-1 text-xs font-medium text-info">{stages}</p>}
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[
              day(o.date),
              o.po_number ? `PO ${o.po_number}` : "",
              plural(o.store_count, "store"),
              plural(o.line_count, "line"),
              `${num(o.total_sft)} sft`,
              photos ? plural(photos, "photo") : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {!open && o.feedback && (
            <span className="mt-1 block">
              <Stars value={o.feedback.rating} />
            </span>
          )}
          {!open && !o.feedback && o.can_rate && <p className="mt-1 text-xs font-medium text-orange-600">Rate this work</p>}
        </div>
        <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 transition", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-3 border-t bg-muted/20 p-3">
          <OrderBody order={o} />
        </div>
      )}
    </div>
  );
}

/** The rating, our news, and each store with its lines and photos. */
export function OrderBody({ order: o }: { order: ClientOrder }) {
  return (
    <>
      <OrderRating key={`${o.feedback?.updated_at}${o.feedback?.replied_at}`} order={o} />
      {o.updates.length > 0 && (
        <div>
          <p className="text-sm font-medium">Updates from us</p>
          <ul className="mt-1 grid gap-2 border-l-2 border-primary/40 pl-3 text-sm">
            {o.updates.map((u) => (
              <li key={u.id}>
                <p className="as-typed whitespace-pre-line break-words">{u.body}</p>
                <p className="text-xs text-muted-foreground">{day(u.created_at)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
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
          <BeforeAfter order={o.id} photos={st.photos} name={st.store_name} />
        </div>
      ))}
      {o.recce_photos.map((r) => (
        <div key={`r${r.id}`}>
          <p className="text-sm font-medium">Site visit photos · {r.store_name}</p>
          <BeforeAfter order={o.id} photos={r.photos} name={r.store_name} recce />
        </div>
      ))}
    </>
  );
}
