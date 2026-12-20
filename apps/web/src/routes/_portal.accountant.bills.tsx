import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlarmClock, CheckCircle2, IndianRupee, Search, Wallet } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { LinkRow } from "@/components/orders/LinkRow";
import { CsmTag } from "@/components/orders/CsmTag";
import { AgingBadge, ScrollTable, formatCurrency, type AgingThresholds } from "@/components/dashboard/DashboardBits";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchBills, type BillRow, type BillView } from "@/api/billing";
import { cn } from "@/lib/utils";

const VIEWS: { key: BillView; label: string }[] = [
  { key: "collect", label: "To collect" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
  { key: "all", label: "All bills" },
];

export const Route = createFileRoute("/_portal/accountant/bills")({
  validateSearch: (s: Record<string, unknown>): { view?: BillView } =>
    VIEWS.some((v) => v.key === s.view) ? { view: s.view as BillView } : {},
  head: () => ({ meta: [{ title: "Requested Bills — SBD CRM" }] }),
  component: RequestedBills,
});

/** Days past the due date: amber from a week, red from a month. */
const PAST_DUE: AgingThresholds = { warn: 7, severe: 30 };
const TH = "px-4 py-2.5 font-medium text-muted-foreground";
const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");

const STATE: Record<BillRow["state"], { label: string; cls: string }> = {
  unpaid: { label: "Unpaid", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  part_paid: { label: "Part paid", cls: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400" },
  paid: { label: "Paid", cls: "border-success/30 bg-success/10 text-success" },
  closed: { label: "Closed short", cls: "border-muted bg-muted text-muted-foreground" },
};

/**
 * Requested Bills (change list 2026-12-20 H): every bill raised, with what is left to collect.
 * Overdue is a view here, not a page of its own. Cash bills come first in To collect: the
 * customer pays on installation.
 */
function RequestedBills() {
  const { view = "collect" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["billing-bills", view], queryFn: () => fetchBills(view) });
  const [query, setQuery] = useState("");

  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    const all = data?.bills ?? [];
    if (!term) return all;
    return all.filter((b) => `${b.invoice_no} ${b.order_no} ${b.client_name} ${b.csm_name}`.toLowerCase().includes(term));
  }, [data, query]);

  const open = view === "collect" || view === "overdue";

  return (
    <>
      <PageHeader
        title="Requested Bills"
        description="Bills raised and what is left to collect. Open a bill's order to record a payment."
        crumbs={[{ label: "Accountant" }, { label: "Requested Bills" }]}
      />
      {isLoading && !data ? (
        <LoadingState label="Loading bills…" />
      ) : !data ? (
        <ErrorState title="Couldn't load bills" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
            <KpiCard label="To collect" value={formatCurrency(data.outstanding)} icon={Wallet} accent="orange" />
            <KpiCard label="Bills unpaid" value={data.counts.collect} icon={IndianRupee} accent="primary" />
            <KpiCard label="Overdue" value={data.counts.overdue} icon={AlarmClock} accent="warning" />
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-sm" role="tablist" aria-label="Bills">
              {VIEWS.map((v) => (
                <button
                  key={v.key}
                  type="button"
                  role="tab"
                  aria-selected={view === v.key}
                  onClick={() => navigate({ search: { view: v.key }, replace: true })}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
                    view === v.key ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {v.label}
                  <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", view === v.key ? "bg-white/20" : "bg-muted")}>
                    {data.counts[v.key]}
                  </span>
                </button>
              ))}
            </div>
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a bill, order, client or CSM"
                className="h-9 pl-9"
                aria-label="Find a bill, order, client or CSM"
              />
            </div>
          </div>

          {rows.length === 0 ? (
            <p className="mt-6 rounded-xl border p-8 text-center text-sm text-muted-foreground">
              {query ? "No bill matches." : view === "overdue" ? "No bill is past its due date." : view === "collect" ? "Every bill is paid." : "No bills yet."}
            </p>
          ) : (
            <div className="mt-4 overflow-hidden rounded-xl border">
              <ScrollTable label="Bills">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-blue-500/5">
                      <th scope="col" className={cn(TH, "text-left")}>Bill</th>
                      <th scope="col" className={cn(TH, "text-left")}>Order</th>
                      <th scope="col" className={cn(TH, "text-left")}>Client</th>
                      <th scope="col" className={cn(TH, "text-right")}>Billed on</th>
                      <th scope="col" className={cn(TH, "text-right")}>Amount</th>
                      <th scope="col" className={cn(TH, "text-right")}>{open ? "To collect" : "Received"}</th>
                      <th scope="col" className={cn(TH, "text-right")}>{open ? "Past due" : "Status"}</th>
                      {open && <th scope="col" className={cn(TH, "text-right")}><span className="sr-only">Action</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((b) => (
                      <LinkRow
                        key={b.invoice_id}
                        to="/accountant/billing/$id"
                        params={{ id: String(b.order_id) }}
                        className="border-b transition-colors last:border-0 hover:bg-blue-500/5"
                      >
                        <td className="whitespace-nowrap px-4 py-2.5 text-xs">
                          <span className="font-medium">{b.invoice_no}</span>
                          {b.is_cash && (
                            <span className="ml-1.5 rounded-full border border-orange-500/30 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 dark:text-orange-400">
                              Cash
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <Link
                            to="/accountant/billing/$id"
                            params={{ id: String(b.order_id) }}
                            className="font-mono text-xs font-medium text-primary hover:underline"
                          >
                            {b.order_no}
                          </Link>
                          <CsmTag id={b.csm_id} name={b.csm_name} className="block" />
                        </td>
                        <td className="px-4 py-2.5 text-xs">{b.client_name}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs text-muted-foreground">{day(b.billing_date)}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums">{formatCurrency(b.bill_amount)}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-sm font-semibold tabular-nums">
                          {open ? (
                            <span className="text-orange-600 dark:text-orange-400">{formatCurrency(b.outstanding)}</span>
                          ) : (
                            <span>{formatCurrency(b.amount_received)}</span>
                          )}
                          {open && b.amount_received > 0 && (
                            <span className="block text-[11px] font-normal text-muted-foreground">{formatCurrency(b.amount_received)} received</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right">
                          {open ? (
                            b.days_overdue > 0 ? <AgingBadge days={b.days_overdue} thresholds={PAST_DUE} /> : <span className="text-xs text-muted-foreground">Due {day(b.due_date)}</span>
                          ) : (
                            <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", STATE[b.state].cls)}>
                              {STATE[b.state].label}
                            </span>
                          )}
                        </td>
                        {open && (
                          <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                            <Link
                              to="/accountant/billing/$id"
                              params={{ id: String(b.order_id) }}
                              className={buttonVariants({ size: "sm", variant: "secondary", className: "rounded-lg border border-primary/40" })}
                            >
                              <CheckCircle2 className="mr-1 h-3.5 w-3.5" aria-hidden /> Record payment
                            </Link>
                          </td>
                        )}
                      </LinkRow>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
              {data.more > 0 && (
                <p className="border-t px-4 py-2 text-center text-xs text-muted-foreground">
                  Showing the newest 500. Search to find an older bill.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
