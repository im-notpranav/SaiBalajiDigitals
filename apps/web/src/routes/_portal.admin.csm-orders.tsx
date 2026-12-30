import { BranchTag } from "@/components/orders/BranchTag";
import { useMemo } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { apiFetch } from "@/api/client";
import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { useRowLink } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { STAGE_STYLES, type StageKey } from "@/lib/order-stage";
import { cn } from "@/lib/utils";

interface CsmOrder {
  id: number;
  order_no: string;
  client_name: string;
  csm_id: number | null;
  csm: string;
  date: string;
  locations: string;
  stage: StageKey;
  amount: number;
  billed: number;
  tax: number;
  received: number;
  due: number;
}
interface Totals {
  key: string;
  csm: string;
  orders: number;
  open: number;
  amount: number;
  billed: number;
  received: number;
  due: number;
}

export const Route = createFileRoute("/_portal/admin/csm-orders")({
  head: () => ({ meta: [{ title: "CSM Orders — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { csm?: string } => ({ csm: s.csm == null || s.csm === "" ? undefined : String(s.csm) }),
  component: CsmOrdersPage,
});

const keyOf = (o: CsmOrder) => String(o.csm_id ?? o.csm);
const TH = "whitespace-nowrap px-3 py-2.5 text-left text-xs font-medium text-muted-foreground";
const TD = "px-3 py-2.5 text-sm";
const NUM = "whitespace-nowrap text-right tabular-nums";

/**
 * Every CSM's orders with the amount on each (owner, 2026-12-26), for the Operations Head: totals
 * by CSM on top, and the orders of the one picked, or of all, below.
 */
function CsmOrdersPage() {
  const { csm } = Route.useSearch();
  const navigate = Route.useNavigate();
  const link = useRowLink();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["dashboard", "csm-orders"],
    queryFn: () => apiFetch<{ orders: CsmOrder[] }>("/dashboard/csm-orders"),
  });
  const totals = useMemo(() => {
    const by = new Map<string, Totals>();
    for (const o of data?.orders ?? []) {
      const key = keyOf(o);
      const row = by.get(key) ?? { key, csm: o.csm, orders: 0, open: 0, amount: 0, billed: 0, received: 0, due: 0 };
      row.orders++;
      if (o.stage !== "completed") row.open++;
      row.amount += o.amount;
      row.billed += o.billed;
      row.received += o.received;
      row.due += o.due;
      by.set(key, row);
    }
    return [...by.values()].sort((a, b) => b.amount - a.amount);
  }, [data]);
  const picked = totals.find((r) => r.key === csm);
  const t = useTableTools(
    picked ? data?.orders.filter((o) => keyOf(o) === csm) : data?.orders,
    {
      Order: (o) => o.order_no,
      Client: (o) => o.client_name,
      CSM: (o) => o.csm,
      Date: { date: (o) => o.date },
      Stage: (o) => STAGE_STYLES[o.stage].label,
      Amount: { number: (o) => o.amount, unit: "₹" },
      Billed: { number: (o) => o.billed, unit: "₹" },
      Received: { number: (o) => o.received, unit: "₹" },
      Due: { number: (o) => o.due, unit: "₹" },
    },
    { more: (o) => o.locations, placeholder: "Search order, client, CSM or location" },
  );
  const sum = (pick: (o: CsmOrder) => number) => inr(t.rows.reduce((n, o) => n + pick(o), 0));
  const pick = (key?: string) => navigate({ search: { csm: key }, replace: true });

  return (
    <>
      <PageHeader title="CSM Orders" description="Every CSM's orders, with the amount, bills and payments on each." crumbs={[{ label: "CSM Orders" }]} />
      {isLoading ? (
        <LoadingState />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : data.orders.length === 0 ? (
        <EmptyState title="No orders" description="No order in this financial year." />
      ) : (
        <>
          <section className="surface-panel mb-4 overflow-hidden" aria-labelledby="by-csm">
            <h2 id="by-csm" className="border-b p-3 font-semibold">By CSM</h2>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className={TH}>CSM</th>
                    {["Orders", "Open", "Amount", "Billed", "Received", "Due"].map((h) => <th key={h} className={cn(TH, "text-right")}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {totals.map((r) => (
                    <tr key={r.key} className={cn("border-b last:border-0", r.key === csm ? "bg-primary/10" : "hover:bg-muted/20")}>
                      <td className={TD}>
                        <button type="button" aria-pressed={r.key === csm} onClick={() => pick(r.key === csm ? undefined : r.key)} className="text-left font-medium text-primary hover:underline">{r.csm}</button>
                      </td>
                      <td className={cn(TD, NUM)}>{r.orders}</td>
                      <td className={cn(TD, NUM)}>{r.open}</td>
                      <td className={cn(TD, NUM, "font-semibold")}>{inr(r.amount)}</td>
                      <td className={cn(TD, NUM)}>{inr(r.billed)}</td>
                      <td className={cn(TD, NUM)}>{inr(r.received)}</td>
                      <td className={cn(TD, NUM)}>{inr(r.due)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface-panel overflow-hidden" aria-labelledby="csm-orders">
            <div className="flex flex-wrap items-center gap-2 border-b p-3">
              <h2 id="csm-orders" className="font-semibold">{picked ? `${picked.csm}'s orders` : "All orders"}</h2>
              {picked && <button type="button" onClick={() => pick()} className="text-xs font-medium text-primary hover:underline">Show every CSM</button>}
              <div className="min-w-64 flex-1">{t.bar}</div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-muted/30">
                    {["Order", "Client", "CSM", "Date", "Stage"].map((h) => <th key={h} className={TH}>{h}{t.filter(h)}</th>)}
                    {["Amount", "Billed", "Received", "Due"].map((h) => <th key={h} className={cn(TH, "text-right")}>{h}{t.filter(h)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {t.rows.length === 0 && <NoMatch cols={9} />}
                  {t.rows.map((o) => {
                    const { className, ...row } = link({ to: "/admin/orders/$id", params: { id: String(o.id) } });
                    return (
                      <tr key={o.id} {...row} className={cn("border-b last:border-0 hover:bg-muted/20", className)}>
                        <td className={TD}><Link to="/admin/orders/$id" params={{ id: String(o.id) }} className="font-mono text-xs font-semibold text-primary hover:underline">{o.order_no}<BranchTag of={o} /></Link></td>
                        <td className={TD}><ClientName name={o.client_name} /></td>
                        <td className={TD}>{o.csm}</td>
                        <td className={cn(TD, "whitespace-nowrap")}>{format(new Date(o.date), "dd MMM yyyy")}</td>
                        <td className={TD}><span className={cn("whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium", STAGE_STYLES[o.stage].badge)}>{STAGE_STYLES[o.stage].label}</span></td>
                        <td className={cn(TD, NUM, "font-semibold")}>{inr(o.amount)}</td>
                        <td className={cn(TD, NUM)}>{inr(o.billed)}</td>
                        <td className={cn(TD, NUM)}>{inr(o.received)}</td>
                        <td className={cn(TD, NUM)}>{inr(o.due)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                {t.rows.length > 0 && (
                  <tfoot>
                    <tr className="border-t bg-muted/30 font-semibold">
                      <td className={TD} colSpan={5}>Total of {t.rows.length} orders</td>
                      <td className={cn(TD, NUM)}>{sum((o) => o.amount)}</td>
                      <td className={cn(TD, NUM)}>{sum((o) => o.billed)}</td>
                      <td className={cn(TD, NUM)}>{sum((o) => o.received)}</td>
                      <td className={cn(TD, NUM)}>{sum((o) => o.due)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
