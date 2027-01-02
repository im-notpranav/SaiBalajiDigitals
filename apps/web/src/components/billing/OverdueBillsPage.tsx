import { BranchTag } from "@/components/orders/BranchTag";
import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlarmClock, IndianRupee, Users } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { LinkRow } from "@/components/orders/LinkRow";
import { AgingBadge, ScrollTable, formatCurrency, type AgingThresholds } from "@/components/dashboard/DashboardBits";
import { fetchOverdueBills } from "@/api/billing";
import { BillNumber } from "@/components/billing/BillNumber";
import { BillTags } from "@/components/billing/BillTags";
import { cn } from "@/lib/utils";

/** Days past the due date: amber from a week, red from a month. */
const PAST_DUE: AgingThresholds = { warn: 7, severe: 30 };
const TH = "px-4 py-2.5 font-medium text-muted-foreground";

/**
 * Bills not paid in full past their due date: the billing date plus the client's credit days
 * (Master Library, 30 unless set). Role review D15, 2026-12-11.
 */
export function OverdueBillsPage({
  crumbs,
  orderPath = "/accountant/billing/$id",
}: {
  crumbs: { label: string; to?: string }[];
  /** Where an order opens: Accounts' billing screen, or the Admin's order page. */
  orderPath?: "/accountant/billing/$id" | "/admin/orders/$id";
}) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["billing-overdue"], queryFn: fetchOverdueBills });
  const t = useTableTools(
    data?.bills,
    {
      CSM: (b) => b.csm_name ?? "",
      Client: (b) => b.client_name,
      Invoice: (b) => b.invoice_no,
      Order: (b) => b.order_no,
      "Billed on": { date: (b) => b.billing_date },
      Due: { date: (b) => b.due_date },
      Outstanding: { number: (b) => b.outstanding, unit: "₹" },
      "Past due": { number: (b) => b.days_overdue, unit: "days" },
    },
    { more: (b) => `${b.order_no} ${b.outstanding}`, placeholder: "Search order, client, CSM or invoice" },
  );

  return (
    <>
      <PageHeader
        title="Overdue Bills"
        description="Bills still unpaid after the client's credit days. Set each client's credit days in the Master Library."
        crumbs={crumbs}
      />
      {isLoading ? (
        <LoadingState label="Loading overdue bills…" />
      ) : !data ? (
        <ErrorState title="Couldn't load overdue bills" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
            <KpiCard label="Overdue bills" value={data.count} icon={AlarmClock} accent="warning" />
            <KpiCard label="Outstanding" value={formatCurrency(data.outstanding)} icon={IndianRupee} accent="warning" />
            <KpiCard label="Clients" value={data.clients.length} icon={Users} accent="primary" />
          </div>

          {data.count === 0 ? (
            <p className="mt-8 rounded-xl border p-8 text-center text-sm text-muted-foreground">
              No bill is past its due date.
            </p>
          ) : (
            <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
              <div className="overflow-hidden rounded-xl border">
                <div className="border-b p-3">{t.bar}</div>
                <ScrollTable label="Overdue bills">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-red-500/5">
                        <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} CSM{t.filter("CSM")}</th>
                        <th scope="col" className={cn(TH, "text-left")}>Client{t.filter("Client")}</th>
                        <th scope="col" className={cn(TH, "text-left")}>Invoice{t.filter("Invoice")}</th>
                        <th scope="col" className={cn(TH, "text-right")}>Billed on{t.filter("Billed on")}</th>
                        <th scope="col" className={cn(TH, "text-right")}>Due{t.filter("Due")}</th>
                        <th scope="col" className={cn(TH, "text-right")}>Outstanding{t.filter("Outstanding")}</th>
                        <th scope="col" className={cn(TH, "text-right")}>Past due{t.filter("Past due")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {t.rows.length === 0 && <NoMatch cols={7} />}
                      {t.rows.map((b) => (
                        <LinkRow
                          key={b.invoice_id}
                          to={orderPath}
                          params={{ id: String(b.order_id) }}
                          className="border-b transition-colors last:border-0 hover:bg-red-500/5"
                        >
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <Link
                              to={orderPath}
                              params={{ id: String(b.order_id) }}
                              className="font-mono text-xs font-medium text-primary hover:underline"
                            >
                              {b.order_no}<BranchTag of={b} />
                            </Link>
                            <span className="block text-[11px] text-muted-foreground">{b.csm_name}</span>
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <ClientName name={b.client_name} />
                            <span className="block text-[11px] text-muted-foreground">{b.credit_days} credit days</span>
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <BillNumber orderId={b.order_id} invoiceId={b.invoice_id} no={b.invoice_no} />
                            <BillTags of={b} className="mt-1" />
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs text-muted-foreground">
                            {format(new Date(b.billing_date), "dd MMM yyyy")}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs text-muted-foreground">
                            {format(new Date(b.due_date), "dd MMM yyyy")}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs font-medium tabular-nums">
                            {formatCurrency(b.outstanding)}
                            {b.amount_received > 0 && (
                              <span className="block text-[11px] font-normal text-muted-foreground">
                                of {formatCurrency(b.bill_amount)}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <AgingBadge days={b.days_overdue} thresholds={PAST_DUE} />
                          </td>
                        </LinkRow>
                      ))}
                    </tbody>
                  </table>
                </ScrollTable>
              </div>

              <div className="h-fit overflow-hidden rounded-xl border">
                <h2 className="border-b bg-muted/30 px-4 py-2.5 text-sm font-semibold">By client</h2>
                <ul>
                  {data.clients.map((c) => (
                    <li key={c.client_name} className="flex items-center justify-between gap-3 border-b px-4 py-2.5 text-sm last:border-0">
                      <span className="min-w-0">
                        <span className="block truncate font-medium"><ClientName name={c.client_name} /></span>
                        <span className="block text-[11px] text-muted-foreground">
                          {c.bills} bill{c.bills === 1 ? "" : "s"}, oldest {c.oldest_days}D past due
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">{formatCurrency(c.outstanding)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
