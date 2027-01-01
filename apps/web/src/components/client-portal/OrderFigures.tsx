import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardList, Hash, IndianRupee } from "lucide-react";
import { fetchClientFigures } from "@/api/clientPortal";
import { DateRangeControl, formatCurrency, useDateRange } from "@/components/dashboard/DashboardBits";
import { FiguresSwitch, type ViewMode } from "@/components/dashboard/PipelineStages";
import { KpiCard } from "@/components/kpi/KpiCard";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { clientState, statesShown } from "@/lib/client-state";
import { cn } from "@/lib/utils";

const count = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

/** The client's orders by order date: how many, their value and pieces, and where they are (owner, 2026-12-31). */
export function OrderFigures() {
  const { range, setRange, from, to } = useDateRange();
  const [mode, setMode] = useState<ViewMode>("amount");
  const { data, error, refetch } = useQuery({
    queryKey: ["client-portal", "figures", from, to],
    queryFn: () => fetchClientFigures(from, to),
    placeholderData: keepPreviousData,
    refetchInterval: 120_000,
  });
  const list = { to: "/client/order-status", search: { from, to }, cta: "Open these orders" };

  return (
    <section className="space-y-3" aria-labelledby="order-figures">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="order-figures" className="text-base font-semibold">
          My orders
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <FiguresSwitch value={mode} onChange={setMode} />
          <DateRangeControl range={range} onChange={setRange} />
        </div>
      </div>
      {!data ? (
        error ? <ErrorState title="Couldn't load your figures" error={error} onRetry={() => refetch()} /> : <LoadingState label="Loading your figures…" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <KpiCard label="Total Orders" value={count(data.total.orders)} hint="Dated in this range" icon={ClipboardList} accent="primary" {...list} />
            <KpiCard label="Total Quantity" value={count(data.total.qty)} hint="Pieces in those orders" icon={Hash} accent="info" {...list} />
            <div className="col-span-2 sm:col-span-1">
              <KpiCard label="Total Amount" value={formatCurrency(data.total.amount)} hint="Order value, before GST" icon={IndianRupee} accent="orange" {...list} />
            </div>
          </div>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Where these orders are">
            {statesShown(data.states).map((key) => {
              const s = clientState(key);
              const f = data.states[key];
              return (
                <li key={key}>
                  <Link
                    to="/client/order-status"
                    search={{ state: key, from, to }}
                    title={s.means}
                    className="flex h-full flex-col rounded-xl border bg-card p-3 transition-[border-color,box-shadow] hover:border-primary/40 hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={cn("self-start whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium", s.style.badge)}>{s.label}</span>
                    <span className="mt-2 text-xl font-bold tabular-nums">{count(f.orders)}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{mode === "amount" ? formatCurrency(f.amount) : `${count(f.qty)} pcs`}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
