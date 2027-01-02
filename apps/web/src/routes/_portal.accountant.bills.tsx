import { BranchTag } from "@/components/orders/BranchTag";
import { CashContactLine } from "@/components/common/CashContact";
import { ClientName } from "@/components/common/ClientName";
import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlarmClock, CheckCircle2, IndianRupee, Wallet } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { LinkRow } from "@/components/orders/LinkRow";
import { CsmTag } from "@/components/orders/CsmTag";
import { AgingBadge, ScrollTable, formatCurrency, type AgingThresholds } from "@/components/dashboard/DashboardBits";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { fetchBills, type BillRow, type BillView } from "@/api/billing";
import { BillNumber } from "@/components/billing/BillNumber";
import { BillTags } from "@/components/billing/BillTags";
import { BillPapersDialog, PapersLine } from "@/components/billing/BillPaperMarks";
import { StatementButton } from "@/components/billing/StatementButton";
import { TopClientsPanel } from "@/components/csm/TopClients";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

const VIEWS: { key: BillView; label: string }[] = [
  { key: "collect", label: "To collect" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
  { key: "all", label: "All" },
];

export const Route = createFileRoute("/_portal/accountant/bills")({
  validateSearch: (s: Record<string, unknown>): { view?: BillView } =>
    VIEWS.some((v) => v.key === s.view) ? { view: s.view as BillView } : {},
  head: () => ({ meta: [{ title: "Receivables — SBD BMS" }] }),
  component: Receivables,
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

/** Only a tax invoice has a second copy to come back signed. */
const hasPapers = (b: BillRow) => b.invoice_id !== null && !b.is_cash && !b.no_bill;
const papersOf = (b: BillRow) => (!hasPapers(b) ? "No papers" : [!b.second_copy_on && "2nd copy pending", b.grn_needed && !b.grn_received_on && "GRN pending"].filter(Boolean).join(", ") || "All received");

/**
 * Receivables (change list 2026-12-20 H, renamed 2026-12-22): every bill raised, with what is left to collect.
 * Overdue is a view here, not a page of its own. A cash customer's order is here from the day it is
 * made (owner, 2026-12-28), named by the customer: its cash number is only a small reference.
 */
function Receivables() {
  const { view = "collect" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["billing-bills", view], queryFn: () => fetchBills(view) });
  const t = useTableTools(
    data?.bills,
    {
      Client: (b) => b.cash_contact?.name ?? b.client_name,
      CSM: (b) => b.csm_name,
      Status: (b) => STATE[b.state].label,
      Bill: (b) => b.invoice_no ?? "No bill yet",
      Order: (b) => b.order_no,
      "Billed on": { date: (b) => b.billing_date },
      Amount: { number: (b) => b.bill_amount, unit: "₹" },
      Left: { number: (b) => (view === "collect" || view === "overdue" ? b.outstanding : b.amount_received), unit: "₹" },
      Due: { number: (b) => b.days_overdue, unit: "days" },
      Papers: papersOf,
    },
    { more: (b) => `${b.invoice_no ?? ""} ${b.order_no} ${b.cash_contact?.phone ?? ""} ${b.cash_contact?.area ?? ""}`, placeholder: "Search bill, order, client, phone or CSM" },
  );
  const rows = t.rows;
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [marking, setMarking] = useState(false);
  const markable = rows.filter(hasPapers).map((b) => b.invoice_id!);
  // Only what is still on the screen is marked, whatever was ticked before a filter.
  const chosen = markable.filter((id) => picked.has(id));
  const all = markable.length > 0 && chosen.length === markable.length;

  const open = view === "collect" || view === "overdue";

  return (
    <>
      <PageHeader
        title="Receivables"
        description="Bills raised, orders of cash customers and No Bill clients, and what is left to collect."
        crumbs={[{ label: "Accountant" }, { label: "Receivables" }]}
        actions={<StatementButton />}
      />
      {isLoading && !data ? (
        <LoadingState label="Loading bills…" />
      ) : !data ? (
        <ErrorState title="Couldn't load bills" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
            <KpiCard label="To collect" value={formatCurrency(data.outstanding)} icon={Wallet} accent="orange" />
            <KpiCard label="Waiting for payment" value={data.counts.collect} icon={IndianRupee} accent="primary" />
            <KpiCard label="Overdue" value={data.counts.overdue} icon={AlarmClock} accent="warning" />
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            <ViewTabs label="Bills" views={VIEWS} value={view} counts={data.counts} onChange={(key) => navigate({ search: { view: key }, replace: true })} />
            <div className="min-w-72 flex-1">{t.bar}</div>
          </div>
          {chosen.length > 0 && (
            <div role="status" className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-20 mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-blue-500/40 bg-card px-4 py-2.5 text-sm shadow-sm">
              <span className="min-w-0 flex-1"><strong>{chosen.length}</strong> {chosen.length === 1 ? "bill" : "bills"} picked</span>
              <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
              <Button size="sm" onClick={() => setMarking(true)}>Mark 2nd copy or GRN</Button>
            </div>
          )}

          {rows.length === 0 && !t.narrowed ? (
            <p className="mt-6 rounded-xl border p-8 text-center text-sm text-muted-foreground">
              {view === "overdue" ? "No bill is past its due date." : view === "collect" ? "Every bill is paid." : "No bills yet."}
            </p>
          ) : (
            <div className="mt-4 overflow-hidden rounded-xl border">
              <ScrollTable label="Bills">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-blue-500/5">
                      <th scope="col" className={cn(TH, "text-left")}><span className="flex items-center gap-3"><Checkbox aria-label="Pick every bill shown" disabled={!markable.length} checked={all ? true : chosen.length ? "indeterminate" : false} onCheckedChange={() => setPicked(all ? new Set() : new Set(markable))} /><span>Bill{t.filter("Bill")}</span></span></th>
                      <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} / CSM {t.filter("CSM")}</th>
                      <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
                      <th scope="col" className={cn(TH, "text-right")}>Billed on{t.filter("Billed on")}</th>
                      <th scope="col" className={cn(TH, "text-right")}>Amount{t.filter("Amount")}</th>
                      <th scope="col" className={cn(TH, "text-right")}>{open ? "To collect" : "Received"}{t.filter("Left")}</th>
                      <th scope="col" className={cn(TH, "text-right")}>{open ? <>Past due {t.filter("Due")}</> : <>Status {t.filter("Status")}</>}</th>
                      <th scope="col" className={cn(TH, "text-left")}>Papers{t.filter("Papers")}</th>
                      {open && <th scope="col" className={cn(TH, "text-right")}><span className="sr-only">Action</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={9} className="p-8 text-center text-sm text-muted-foreground">No bill matches.</td>
                      </tr>
                    )}
                    {rows.map((b) => (
                      <LinkRow
                        key={b.invoice_id ?? `order-${b.order_id}`}
                        to="/accountant/billing/$id"
                        params={{ id: String(b.order_id) }}
                        className="border-b transition-colors last:border-0 hover:bg-blue-500/5"
                      >
                        <td className="whitespace-nowrap px-4 py-2.5 text-xs">
                          {hasPapers(b) && <Checkbox className="mr-3 inline-grid align-middle" onClick={(e) => e.stopPropagation()} aria-label={`Pick bill ${b.invoice_no}`} checked={picked.has(b.invoice_id!)} onCheckedChange={(on) => setPicked((s) => { const next = new Set(s); if (on) next.add(b.invoice_id!); else next.delete(b.invoice_id!); return next; })} />}
                          {!b.is_cash && !b.no_bill && <BillNumber orderId={b.order_id} invoiceId={b.invoice_id!} no={b.invoice_no} />}
                          {(b.is_cash || b.no_bill) && (
                            <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 dark:text-orange-400">
                              {b.is_cash ? "Cash" : "No Bill"}
                            </span>
                          )}
                          {(b.is_cash || b.no_bill) && <span className="mt-1 block text-[11px] text-muted-foreground">{b.invoice_no ?? (b.is_cash ? "Bill on installation" : "Entered on installation")}</span>}
                          {b.rate_waiting && <span className="block text-[11px] font-medium text-orange-600 dark:text-orange-400">Rate not approved yet</span>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <Link
                            to="/accountant/billing/$id"
                            params={{ id: String(b.order_id) }}
                            className="font-mono text-xs font-medium text-primary hover:underline"
                          >
                            {b.order_no}<BranchTag of={b} />
                          </Link>
                          <CsmTag id={b.csm_id} name={b.csm_name} className="block" />
                          <BillTags of={b} className="mt-1 flex-col" />
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          <ClientName name={b.client_name} person={b.cash_contact?.name} className={b.is_cash ? "text-sm font-semibold" : undefined} />
                          {b.cash_contact && <CashContactLine contact={b.cash_contact} className="text-muted-foreground" />}
                        </td>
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
                            b.days_overdue > 0 ? <AgingBadge days={b.days_overdue} thresholds={PAST_DUE} /> : <span className="text-xs text-muted-foreground">{b.due_date ? `Due ${day(b.due_date)}` : "Not installed yet"}</span>
                          ) : (
                            <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", STATE[b.state].cls)}>
                              {STATE[b.state].label}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">{hasPapers(b) ? <PapersLine of={b} /> : <span className="text-xs text-muted-foreground">–</span>}</td>
                        {open && (
                          <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                            <Link
                              to="/accountant/payments/$id"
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
          <div className="mt-6"><TopClientsPanel /></div>
          {marking && <BillPapersDialog ids={chosen} title={`${chosen.length} ${chosen.length === 1 ? "bill" : "bills"}`} onClose={() => setMarking(false)} onSaved={() => setPicked(new Set())} />}
        </>
      )}
    </>
  );
}
