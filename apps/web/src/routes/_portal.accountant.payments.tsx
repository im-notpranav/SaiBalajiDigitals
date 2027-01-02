import { BranchTag } from "@/components/orders/BranchTag";
import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchPaymentOrders, type PayFilter } from "@/api/accounts";
import { Button } from "@/components/ui/button";
import { claimsQuery, PaymentClaimsTable } from "@/components/billing/PaymentClaims";
import { useRemindCsms } from "@/components/billing/BillRequests";
import { CashContactLine } from "@/components/common/CashContact";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools, TableSearch } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable, formatCurrency } from "@/components/dashboard/DashboardBits";
import { BillTags } from "@/components/billing/BillTags";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { LinkRow } from "@/components/orders/LinkRow";
import { useDebounce } from "@/hooks/use-debounce";
import { cn } from "@/lib/utils";

const VIEWS: { key: PayFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unasked", label: "Bill not requested" },
  { key: "none", label: "Not paid" },
  { key: "part", label: "Part paid" },
  { key: "advance", label: "Advance held" },
  { key: "paid", label: "Paid in full" },
];
/** The orders by payment state, and the payments CSMs entered (owner, 2026-12-29). */
const TABS: { key: PayFilter | "claims"; label: string }[] = [...VIEWS, { key: "claims", label: "Entered by CSMs" }];

export const Route = createFileRoute("/_portal/accountant/payments")({
  validateSearch: (s: Record<string, unknown>): { state?: PayFilter; q?: string; view?: "claims" } => ({
    ...(s.view === "claims" ? { view: "claims" as const } : {}),
    ...(VIEWS.some((v) => v.key === s.state) ? { state: s.state as PayFilter } : {}),
    ...(typeof s.q === "string" && s.q ? { q: s.q } : typeof s.q === "number" ? { q: String(s.q) } : {}),
  }),
  head: () => ({ meta: [{ title: "Payment Update — SBD BMS" }] }),
  component: PaymentUpdate,
});

const TH = "px-4 py-2.5 font-medium text-muted-foreground";
const NUM = "whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums";
const STATE = {
  none: { label: "Not paid", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  part: { label: "Part paid", cls: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400" },
  paid: { label: "Paid in full", cls: "border-success/30 bg-success/10 text-success" },
} as const;
const BILL = {
  requested: { label: "Bill requested", cls: "text-blue-700 dark:text-blue-400" },
  not_requested: { label: "Bill not requested", cls: "text-orange-600 dark:text-orange-400" },
} as const;

/**
 * Payment Update (owner, 2026-12-22): find any order, then record what the client paid on it.
 * Orders still in production come up only when searched, to take an advance (2026-12-24). An
 * installed order whose bill its CSM has not asked for says so, and the CSM can be reminded.
 */
function PaymentUpdate() {
  const { state = "all", q = "", view } = Route.useSearch();
  const showClaims = view === "claims";
  const navigate = Route.useNavigate();
  const [text, setText] = useState(q);
  const term = useDebounce(text.trim(), 300);
  useEffect(() => {
    if (term !== q) navigate({ search: { state, q: term || undefined, view }, replace: true });
  }, [term]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["payment-orders", q, state],
    queryFn: () => fetchPaymentOrders(q, state),
    placeholderData: keepPreviousData,
  });
  const claims = useQuery(claimsQuery("waiting"));
  const t = useTableTools(data?.orders, {
    Order: (r) => r.order_no,
    Date: { date: (r) => r.date },
    Client: (r) => r.cash_contact?.name ?? r.client_name,
    CSM: (r) => r.csm_name,
    "Order value": { number: (r) => r.value, unit: "₹" },
    Billed: { number: (r) => r.billed, unit: "₹" },
    Received: { number: (r) => r.paid, unit: "₹" },
    Balance: { number: (r) => r.balance, unit: "₹" },
    Payment: (r) => STATE[r.state].label,
    Bill: (r) => (r.bill_state ? BILL[r.bill_state].label : "Nothing to bill"),
  });
  const remind = useRemindCsms();
  const unasked = data?.counts.unasked ?? 0;

  return (
    <>
      <PageHeader
        title="Payment Update"
        description="Partly and fully installed orders are listed, and every order of a cash customer or a No Bill client. To record an advance on an order still in production, search for it."
        crumbs={[{ label: "Accountant" }, { label: "Payment Update" }]}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {!showClaims && <TableSearch value={text} onChange={setText} placeholder="Order number, client, store, CSM or bill number" className="max-w-md" />}
        <ViewTabs
          label="Payment state"
          views={TABS}
          value={showClaims ? "claims" : state}
          counts={{ ...data?.counts, claims: claims.data?.waiting }}
          onChange={(key) => navigate({ search: { q: q || undefined, ...(key === "claims" ? { state, view: key } : { state: key }) }, replace: true })}
        />
        <Button size="sm" className="sm:ml-auto" disabled={remind.isPending || unasked === 0} onClick={() => remind.mutate(undefined)}>
          <BellRing aria-hidden /> Remind all CSMs to request bills
        </Button>
        {!showClaims && t.clearFilters}
      </div>
      {showClaims ? (
        <PaymentClaimsTable />
      ) : isLoading ? (
        <LoadingState label="Loading orders…" />
      ) : !data ? (
        <ErrorState title="Couldn't load orders" error={error} onRetry={() => refetch()} />
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <ScrollTable label="Orders and their payments">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-blue-500/5">
                  <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Order{t.filter("Order")}{t.filter("Date")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>CSM {t.filter("CSM")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Order value{t.filter("Order value")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Billed{t.filter("Billed")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Received{t.filter("Received")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Balance{t.filter("Balance")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Payment {t.filter("Payment")}</th>
                  <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Bill{t.filter("Bill")}</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-8 text-center text-sm text-muted-foreground">
                      {q || t.narrowed ? "No order matches." : "No orders here. Search to find one still in production."}
                    </td>
                  </tr>
                )}
                {t.rows.map((r) => (
                  <LinkRow key={r.id} to="/accountant/payments/$id" params={{ id: String(r.id) }} className="border-b transition-colors last:border-0 hover:bg-blue-500/5">
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <Link to="/accountant/payments/$id" params={{ id: String(r.id) }} className="font-mono text-xs font-medium text-primary hover:underline">
                        {r.order_no}<BranchTag of={r} />
                      </Link>
                      <div className="text-[11px] text-muted-foreground">{format(new Date(r.date), "dd MMM yyyy")}</div>
                      {r.lines_installed === 0 && <div className="text-[11px] font-medium text-orange-600 dark:text-orange-400">Not installed yet</div>}
                      <BillTags of={r} className="mt-1 flex-col" />
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      <ClientName name={r.client_name} person={r.cash_contact?.name} className={r.cash_contact ? "font-semibold" : undefined} />
                      {r.not_billed && (
                        <span className="ml-1.5 whitespace-nowrap rounded-full border border-orange-500/30 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 dark:text-orange-400">
                          {r.cash_contact ? "Cash" : "No Bill"}
                        </span>
                      )}
                      {r.cash_contact && <CashContactLine contact={r.cash_contact} className="text-muted-foreground" />}
                    </td>
                    <td className="px-4 py-2.5 text-xs">{r.csm_name}</td>
                    <td className={NUM}>{formatCurrency(r.value)}</td>
                    <td className={cn(NUM, "text-muted-foreground")}>{r.billed > 0 ? formatCurrency(r.billed) : "–"}</td>
                    <td className={NUM}>
                      {r.paid > 0 ? formatCurrency(r.paid) : "–"}
                      {r.advance > 0 && <span className="block text-[11px] text-blue-700 dark:text-blue-400">{formatCurrency(r.advance)} advance</span>}
                    </td>
                    <td className={cn(NUM, "text-sm font-semibold", r.balance > 0 && "text-orange-600 dark:text-orange-400")}>{formatCurrency(r.balance)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", STATE[r.state].cls)}>{STATE[r.state].label}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      {r.bill_state ? <div className={cn("text-xs font-medium", BILL[r.bill_state].cls)}>{BILL[r.bill_state].label}</div> : <span className="text-muted-foreground">–</span>}
                      {r.can_remind && (
                        <>
                          <Button size="sm" variant="outline" className="mt-1 h-7 text-xs" disabled={remind.isPending} onClick={() => remind.mutate([r.id])} aria-label={`Remind ${r.csm_name} about ${r.order_no}`}>Remind CSM</Button>
                          {r.reminded_at && <div className="text-[11px] text-muted-foreground">Reminded {formatDistanceToNow(new Date(r.reminded_at), { addSuffix: true })}</div>}
                        </>
                      )}
                    </td>
                  </LinkRow>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          {data.more > 0 && <p className="border-t px-4 py-2 text-center text-xs text-muted-foreground">Showing the newest 300. Search to find an older order.</p>}
        </div>
      )}
    </>
  );
}
