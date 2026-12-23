import { ClientName } from "@/components/common/ClientName";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileClock, IndianRupee, Loader2, Receipt, Send, X } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { LinkRow } from "@/components/orders/LinkRow";
import { CsmTag } from "@/components/orders/CsmTag";
import { AgingBadge, ScrollTable, formatCurrency } from "@/components/dashboard/DashboardBits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { BillRequestTable, useBillRequests } from "@/components/billing/BillRequests";
import { askForBills, type BillRequestView } from "@/api/accounts";
import { fetchToBill, type ToBillRow } from "@/api/billing";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

type View = "ask" | BillRequestView;
const VIEWS: { key: View; label: string }[] = [
  { key: "ask", label: "To invoice" },
  { key: "open", label: "Waiting for CSM" },
  { key: "submitted", label: "To confirm" },
  { key: "done", label: "Done" },
];

export const Route = createFileRoute("/_portal/accountant/billing")({
  validateSearch: (s: Record<string, unknown>): { view?: View; csm?: number } => ({
    ...(VIEWS.some((v) => v.key === s.view) ? { view: s.view as View } : {}),
    ...(Number.isSafeInteger(Number(s.csm)) && Number(s.csm) > 0 ? { csm: Number(s.csm) } : {}),
  }),
  head: () => ({ meta: [{ title: "Pending Invoicing — SBD CRM" }] }),
  component: PendingInvoicing,
});

const TH = "px-4 py-2.5 font-medium text-muted-foreground";

/**
 * Pending Invoicing (change list 2026-12-20 H, renamed 2026-12-22): every order with installed
 * work not yet on a bill, longest waiting first. The accountant asks the CSM for the bill, the CSM
 * sends it, and it is raised once confirmed here; the order then moves to Receivables. A cash customer's order never shows here: the system bills it when installed.
 */
function PendingInvoicing() {
  const { view = "ask", csm } = Route.useSearch();
  const navigate = Route.useNavigate();
  const qc = useQueryClient();
  const asked = useBillRequests("open");
  const sent = useBillRequests("submitted");
  const askedOf = new Map([...(asked.data?.requests ?? []), ...(sent.data?.requests ?? [])].map((r) => [r.order_id, r]));
  const stateOf = (r: ToBillRow) => {
    const s = askedOf.get(r.id)?.status;
    return s === "SUBMITTED" ? "To confirm" : s ? "Asked" : "Not asked";
  };
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["billing-to-bill"], queryFn: fetchToBill });
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const t = useTableTools(
    data?.orders,
    {
      Client: (r) => r.client_name,
      CSM: (r) => r.csm_name,
      Installed: (r) => (r.stores_installed === r.store_count ? "All stores" : "Some stores"),
      Bill: stateOf,
    },
    { more: (r) => r.order_no, placeholder: "Search order, client or CSM" },
  );
  const rows = t.rows;

  const ask = useMutation({
    mutationFn: (ids: number[]) => askForBills(ids),
    onSuccess: (res) => {
      const count = res.asked + res.reminded;
      const why = [
        res.skipped_recent ? `${res.skipped_recent} reminded in the last hour` : "",
        res.already_sent ? `${res.already_sent} already sent by the CSM` : "",
        res.no_csm.length ? `No active CSM: ${res.no_csm.join(", ")}` : "",
        res.nothing_to_bill.length ? `Nothing to bill: ${res.nothing_to_bill.join(", ")}` : "",
      ].filter(Boolean).join(". ");
      if (count === 0) toast.info("No request sent", { description: why || undefined });
      else toast.success(res.asked ? `Asked for ${res.asked} ${res.asked === 1 ? "bill" : "bills"}` : `Reminded about ${res.reminded}`, { description: why || undefined });
      setPicked(new Set());
      qc.invalidateQueries({ queryKey: ["bill-requests"] });
      qc.invalidateQueries({ queryKey: ["accountant-dashboard"] });
    },
    onError: (err) => toast.error("Could not send the request", { description: friendlyError(err) }),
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
        title="Pending Invoicing"
        description="Installed work with no bill yet. Ask the CSM for the bill, then confirm it."
        crumbs={[{ label: "Accountant" }, { label: "Pending Invoicing" }]}
      />
      <ViewTabs
        label="Pending invoicing"
        views={VIEWS}
        value={view}
        counts={{ ask: data?.orders.length, open: asked.data?.counts.open, submitted: asked.data?.counts.submitted, done: asked.data?.counts.done }}
        onChange={(key) => navigate({ search: { view: key }, replace: true })}
        className="mb-4"
      />
      {view !== "ask" ? (
        <BillRequestTable key={view} view={view} as="accounts" csm={view === "open" ? csm : undefined} onClearCsm={() => navigate({ search: { view }, replace: true })} />
      ) : isLoading ? (
        <LoadingState label="Loading orders to bill…" />
      ) : !data ? (
        <ErrorState title="Couldn't load orders to bill" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
            <KpiCard label="Orders to invoice" value={data.orders.length} icon={Receipt} accent="orange" />
            <KpiCard label="Can be billed now" value={formatCurrency(data.total)} icon={IndianRupee} accent="primary" />
            <KpiCard label="Part installed" value={partOnly} icon={FileClock} accent="info" />
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            <div className="min-w-72">{t.bar}</div>
            {picked.size > 0 ? (
              <span className="inline-flex items-center gap-2 text-sm">
                <span className="font-medium">{picked.size} selected</span>
                <Button size="sm" onClick={() => ask.mutate([...picked])} disabled={ask.isPending}>
                  {ask.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Send className="mr-1.5 h-4 w-4" aria-hidden />}
                  Request {picked.size === 1 ? "the bill" : "bills"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())} aria-label="Clear selection">
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">Tick several orders to request their bills together.</span>
            )}
          </div>

          {rows.length === 0 && !t.narrowed ? (
            <p className="mt-6 rounded-xl border p-8 text-center text-sm text-muted-foreground">
              Nothing installed is waiting for a bill.
            </p>
          ) : (
            <div className="mt-4 overflow-hidden rounded-xl border">
              <ScrollTable label="Orders to bill">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-orange-500/5">
                      <th scope="col" className={cn(TH, "w-10")}><span className="sr-only">Pick</span></th>
                      <th scope="col" className={cn(TH, "text-left")}>Order / CSM {t.filter("CSM")}</th>
                      <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
                      <th scope="col" className={cn(TH, "text-right")}>Installed {t.filter("Installed")}</th>
                      <th scope="col" className={cn(TH, "text-right")}>Order value</th>
                      <th scope="col" className={cn(TH, "text-right")}>Billed</th>
                      <th scope="col" className={cn(TH, "text-right")}>Bill now</th>
                      <th scope="col" className={cn(TH, "text-right")}>Waiting</th>
                      <th scope="col" className={cn(TH, "text-right")}>Request {t.filter("Bill")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={9} className="p-8 text-center text-sm text-muted-foreground">No order matches.</td>
                      </tr>
                    )}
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
                            aria-label={`Pick ${r.order_no} to request its bill`}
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
                        <td className="px-4 py-2.5 text-xs"><ClientName name={r.client_name} /></td>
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
                          {stateOf(r) === "To confirm" ? (
                            <Button size="sm" className="rounded-lg" onClick={() => navigate({ search: { view: "submitted" } })}>Confirm</Button>
                          ) : (
                            <Button
                              size="sm"
                              variant={stateOf(r) === "Asked" ? "outline" : "default"}
                              className="rounded-lg"
                              disabled={ask.isPending || r.csm_id == null}
                              onClick={() => ask.mutate([r.id])}
                            >
                              {stateOf(r) === "Asked" ? "Remind" : "Request bill"}
                            </Button>
                          )}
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
