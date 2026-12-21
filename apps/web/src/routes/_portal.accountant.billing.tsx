import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { BellRing, IndianRupee, Loader2, Receipt, Search, X } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { LinkRow } from "@/components/orders/LinkRow";
import { CsmTag } from "@/components/orders/CsmTag";
import { AgingBadge, ScrollTable, formatCurrency } from "@/components/dashboard/DashboardBits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { fetchToBill, type ToBillRow } from "@/api/billing";
import { remindInvoiceDetails } from "@/api/orders";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/accountant/billing")({
  head: () => ({ meta: [{ title: "Request Bill — SBD CRM" }] }),
  component: RequestBill,
});

const TH = "px-4 py-2.5 font-medium text-muted-foreground";

/**
 * Request Bill (change list 2026-12-20 H): every order with installed work not yet on a bill,
 * longest waiting first. Bills raised move the order to Requested Bills once nothing installed
 * is left to bill. A cash customer's order never shows here: the system bills it when installed.
 */
function RequestBill() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["billing-to-bill"], queryFn: fetchToBill });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    const all = data?.orders ?? [];
    if (!term) return all;
    return all.filter((r) => `${r.order_no} ${r.client_name} ${r.csm_name}`.toLowerCase().includes(term));
  }, [data, query]);

  const remind = useMutation({
    mutationFn: (ids: number[]) => remindInvoiceDetails(ids),
    onSuccess: (res) => {
      if (res.reminded === 0) toast.info("No reminder sent", { description: "Reminded in the last hour, or no CSM on the order." });
      else toast.success(`Reminded ${res.csms} ${res.csms === 1 ? "CSM" : "CSMs"} about ${res.reminded} ${res.reminded === 1 ? "order" : "orders"}`);
      setPicked(new Set());
    },
    onError: (err) => toast.error("Could not send the reminder", { description: friendlyError(err) }),
  });

  const toggle = (id: number) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const partOnly = (data?.orders ?? []).filter((r) => r.stores_installed < r.store_count).length;

  return (
    <>
      <PageHeader
        title="Request Bill"
        description="Review cash orders with existing bills, installed work and approved advances."
        crumbs={[{ label: "Accountant" }, { label: "Request Bill" }]}
      />
      {isLoading ? (
        <LoadingState label="Loading orders to bill…" />
      ) : !data ? (
        <ErrorState title="Couldn't load orders to bill" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
            <KpiCard label="Orders to bill" value={data.orders.length} icon={Receipt} accent="orange" />
            <KpiCard label="Can be billed now" value={formatCurrency(data.total)} icon={IndianRupee} accent="primary" />
            <KpiCard label="Part installed" value={partOnly} icon={Receipt} accent="info" />
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find an order, client or CSM"
                className="h-9 pl-9"
                aria-label="Find an order, client or CSM"
              />
            </div>
            {picked.size > 0 ? (
              <span className="inline-flex items-center gap-2 text-sm">
                <span className="font-medium">{picked.size} selected</span>
                <Button size="sm" onClick={() => remind.mutate([...picked])} disabled={remind.isPending}>
                  {remind.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <BellRing className="mr-1.5 h-4 w-4" aria-hidden />}
                  Remind {picked.size === 1 ? "the CSM" : "their CSMs"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())} aria-label="Clear selection">
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">Waiting on invoice details? Tick orders to remind their CSMs.</span>
            )}
          </div>

          {rows.length === 0 ? (
            <p className="mt-6 rounded-xl border p-8 text-center text-sm text-muted-foreground">
              {query ? "No order matches." : "Nothing installed is waiting for a bill."}
            </p>
          ) : (
            <div className="mt-4 overflow-hidden rounded-xl border">
              <ScrollTable label="Orders to bill">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-orange-500/5">
                      <th scope="col" className={cn(TH, "w-10")}><span className="sr-only">Pick</span></th>
                      <th scope="col" className={cn(TH, "text-left")}>Order</th>
                      <th scope="col" className={cn(TH, "text-left")}>Client</th>
                      <th scope="col" className={cn(TH, "text-right")}>Installed</th>
                      <th scope="col" className={cn(TH, "text-right")}>Order value</th>
                      <th scope="col" className={cn(TH, "text-right")}>Billed</th>
                      <th scope="col" className={cn(TH, "text-right")}>Bill now</th>
                      <th scope="col" className={cn(TH, "text-right")}>Waiting</th>
                      <th scope="col" className={cn(TH, "text-right")}><span className="sr-only">Action</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r: ToBillRow) => (
                      <LinkRow
                        key={r.id}
                        to="/accountant/billing/$id"
                        params={{ id: String(r.id) }}
                        className="border-b transition-colors last:border-0 hover:bg-orange-500/5"
                      >
                        <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={picked.has(r.id)}
                            onCheckedChange={() => toggle(r.id)}
                            disabled={r.csm_id == null}
                            aria-label={`Pick ${r.order_no} to remind its CSM`}
                          />
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <Link
                            to="/accountant/billing/$id"
                            params={{ id: String(r.id) }}
                            className="font-mono text-xs font-medium text-primary hover:underline"
                          >
                            {r.order_no}
                          </Link>
                          {r.cash_review ? <div className="text-xs font-medium text-orange-700">Reconcile cash</div> :
                            r.advance_limit > 0 ? <div className="text-xs text-primary">Advance limit {formatCurrency(r.advance_limit)}</div> : null}
                          <CsmTag id={r.csm_id} name={r.csm_name} className="block" />
                        </td>
                        <td className="px-4 py-2.5 text-xs">{r.client_name}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums">
                          {r.stores_installed === r.store_count ? (
                            <span className="text-success">All {r.store_count}</span>
                          ) : (
                            <span className="text-info">{r.stores_installed} of {r.store_count} stores</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{formatCurrency(r.order_value)}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{r.billed > 0 ? formatCurrency(r.billed) : "–"}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right text-sm font-semibold tabular-nums text-orange-600 dark:text-orange-400">{formatCurrency(r.can_bill_now)}</td>
                        <td className="px-4 py-2.5 text-right"><AgingBadge days={r.days_waiting} /></td>
                        <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <Link
                            to="/accountant/billing/$id"
                            params={{ id: String(r.id) }}
                            className={buttonVariants({ size: "sm", className: "rounded-lg" })}
                          >
                            <Receipt className="mr-1 h-3.5 w-3.5" aria-hidden /> Raise bill
                          </Link>
                        </td>
                      </LinkRow>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
            </div>
          )}
        </>
      )}
    </>
  );
}
