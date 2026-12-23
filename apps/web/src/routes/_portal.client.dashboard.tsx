import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ClipboardList, Search } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { fetchClientOrders, type ClientOrder } from "@/api/clientPortal";

export const Route = createFileRoute("/_portal/client/dashboard")({
  head: () => ({ meta: [{ title: "My Orders — SBD CRM" }] }),
  component: ClientDashboard,
});

const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const day = (d: string) =>
  new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const done = (stage: string) => stage === "Installed" || stage === "Completed";

/** The client dashboard (owner, 2026-12-16): this client's orders and where each line is. */
function ClientDashboard() {
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "open" | "done">("all");
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey:["client-portal","orders",page,q,show],
    queryFn:()=>fetchClientOrders(page,q,show),
    placeholderData: old=>old,
    refetchInterval:120_000,
  });
  const orders = data?.orders ?? [];

  if (isLoading) return <LoadingState label="Loading your orders…" />;
  if (isError && !data)
    return <ErrorState title="Couldn't load your orders" error={error} onRetry={() => refetch()} />;
  const s = data!.summary;

  return (
    <>
      <PageHeader
        title={data?.client ? data.client.name : "My Orders"}
        description="Your orders with Sai Balaji Digitals and where each one is."
      />
      {!data?.client ? (
        <EmptyState
          icon={ClipboardList}
          title="No client linked"
          description="Ask Sai Balaji Digitals to link this login to your company."
        />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {(
              [
                ["Orders", s.orders],
                ["In progress", s.in_progress],
                ["Installed", s.installed],
                ["Stores", s.stores],
              ] as const
            ).map(([label, n]) => (
              <div key={label} className="surface-panel p-3">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-2xl font-semibold tabular-nums">{n}</p>
              </div>
            ))}
          </div>
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder="Order no., PO or store"
                value={q}
                onChange={(e) => {setQ(e.target.value);setPage(1)}}
              />
            </div>
            <div className="flex gap-1 rounded-md border p-1 text-sm">
              {(["all", "open", "done"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {setShow(k);setPage(1)}}
                  className={cn(
                    "flex-1 rounded px-3 py-1",
                    show === k ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                  )}
                >
                  {k === "all" ? "All" : k === "open" ? "In progress" : "Installed"}
                </button>
              ))}
            </div>
          </div>
          {(data!.pages>1 || page>1) && <div className="flex items-center justify-between py-3 text-sm">
            <button className="rounded border p-2 disabled:opacity-40" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Previous</button>
            Page {page} of {data!.pages}
            <button className="rounded border p-2 disabled:opacity-40" disabled={page>=data!.pages} onClick={()=>setPage(p=>p+1)}>Next</button>
          </div>}
          {orders.length === 0 ? (
            <EmptyState
              icon={ClipboardList}
              title="No orders here"
              description={q ? "Nothing matches the search." : "Your orders show here once placed."}
            />
          ) : (
            <div className="space-y-2">
              {orders.map((o) => (
                <OrderCard key={o.id} order={o} />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

function OrderCard({ order: o }: { order: ClientOrder }) {
  const [open, setOpen] = useState(false);
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return (
    <div className="surface-panel overflow-hidden">
      <button
        type="button"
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
                <span className="font-normal text-muted-foreground">· {st.location}</span>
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
                      <p className="truncate">{i.media}</p>
                      <p className="text-xs text-muted-foreground">
                        <span className="whitespace-nowrap">{num(i.width_in)} × {num(i.height_in)} in</span> × {num(i.qty)} ={" "}
                        {num(i.total_sft)} sft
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
