import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { fetchLossReport } from "@/api/dashboard";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { TrendingDown, Calendar } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { inr } from "@/lib/format";
import { remarkLabel } from "@/lib/constants";
import { format, subDays } from "date-fns";
import { useRowLink } from "@/hooks/useRowLink";

/** A loss or adjustment row opens its order; one with no order stays put. */
const orderLink = (id: unknown) => (id ? { to: "/admin/orders/$id", params: { id: String(id) } } : null);

export const Route = createFileRoute("/_portal/admin/loss-report")({
  head: () => ({ meta: [{ title: "Loss Report — SBD BMS" }] }),
  component: LossReportPage,
});

function LossReportPage() {
  const rowLink = useRowLink();
  const [startDate, setStartDate] = useState(() => format(subDays(new Date(), 30), "yyyy-MM-dd"));
  const [endDate, setEndDate] = useState(() => format(new Date(), "yyyy-MM-dd"));
  
  const [queryDates, setQueryDates] = useState({ start: startDate, end: endDate });

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["loss-report", queryDates.start, queryDates.end],
    queryFn: () => fetchLossReport({ from: queryDates.start, to: queryDates.end }),
  });

  const handleFilter = (e: React.FormEvent) => {
    e.preventDefault();
    setQueryDates({ start: startDate, end: endDate });
  };

  const t = useTableTools<any>(
    data?.items,
    { Order: (i) => i.order?.order_no ?? "", Amount: { number: (i) => Number(i.amount ?? 0), unit: "₹" }, Client: (i) => i.order?.client_name ?? "", Media: (i) => i.media ?? "", Remark: (i) => (i.remarks ? remarkLabel(i.remarks) : "") },
    { more: (i) => `${i.order?.order_no ?? ""} ${i.remarks_other_text ?? ""}`, placeholder: "Search order, client, media or remark" },
  );

  const totalLoss = useMemo(() => {
    if (!data?.items) return 0;
    return data.items.reduce((sum: number, item: any) => sum + (item.amount || 0), 0);
  }, [data?.items]);

  const byReason = useMemo(() => {
    if (!data?.items) return [];
    const grouped = data.items.reduce((acc: Record<string, { count: number; amount: number; label: string }>, item: any) => {
      const type = item.remarks || "Unknown";
      if (!acc[type]) acc[type] = { count: 0, amount: 0, label: item.remarks ? remarkLabel(item.remarks) : "Unknown" };
      acc[type].count += 1;
      acc[type].amount += (item.amount || 0);
      return acc;
    }, {});
    return Object.values(grouped).sort((a: any, b: any) => b.amount - a.amount);
  }, [data?.items]);

  return (
    <>
      <PageHeader
        title="Loss Report"
        description="Loss from line items with loss remarks, and amount changes (Revised, Extra, Less) apart from it."
        crumbs={[{ label: "Money" }, { label: "Loss Report" }]}
      />
      
      <div className="space-y-4">
        <section className="surface-panel p-3 sm:p-4">
          <form onSubmit={handleFilter} className="grid grid-cols-2 gap-3 sm:flex sm:flex-row sm:gap-4 sm:items-end">
            <div className="flex-1 w-full space-y-2">
              <label htmlFor="loss-from" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" /> Start Date
              </label>
              <Input id="loss-from" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} required />
            </div>
            <div className="flex-1 w-full space-y-2">
              <label htmlFor="loss-to" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" /> End Date
              </label>
              <Input id="loss-to" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} required />
            </div>
            <Button type="submit" className="col-span-2 w-full sm:w-auto">Update Report</Button>
          </form>
        </section>

        {isLoading ? (
          <LoadingState label="Loading loss report…" />
        ) : error ? (
          <ErrorState title="Couldn't load the report" error={error} onRetry={() => refetch()} />
        ) : data?.items?.length === 0 && !(data?.adjustments?.length > 0) ? (
          <EmptyState icon={TrendingDown} title="No lost items in this period" description="Try a wider date range." />
        ) : (
          <>
          {data?.items?.length > 0 && (
          <div className="grid gap-6 lg:grid-cols-3">
            <section className="lg:col-span-2 surface-panel p-0 overflow-hidden">
              <div className="p-4 border-b">
                <h3 className="text-sm font-semibold uppercase tracking-wider">Itemized Loss</h3>
                <div className="mt-3">{t.bar}</div>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order{t.filter("Order")} Client{t.filter("Client")}</TableHead>
                    <TableHead>Media{t.filter("Media")}</TableHead>
                    <TableHead>Remark{t.filter("Remark")}</TableHead>
                    <TableHead className="text-right">Amount{t.filter("Amount")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {t.rows.length === 0 && <NoMatch cols={4} />}
                  {t.rows.map((item: any) => (
                    <TableRow key={item.id} {...rowLink(orderLink(item.order_id))}>
                      <TableCell className="font-medium">
                        {item.order?.order_no || "Unknown"}
                        <div className="text-xs text-muted-foreground font-normal mt-0.5"><ClientName name={item.order?.client_name} /></div>
                      </TableCell>
                      <TableCell>
                        <NameText>{item.media}</NameText>
                        <div className="text-xs text-muted-foreground mt-0.5"><Size w={item.width_inches} h={item.height_inches} /> • {item.qty} qty</div>
                      </TableCell>
                      <TableCell>
                        <span className="text-amber-600 dark:text-amber-500 font-medium">{remarkLabel(item.remarks)}</span>
                        {item.remarks_other_text && <div className="text-xs text-muted-foreground mt-0.5 max-w-[150px] truncate" title={item.remarks_other_text}>{item.remarks_other_text}</div>}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-destructive">
                        {inr(item.amount || 0)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
            
            <section className="space-y-4">
              <div className="surface-panel p-4">
                <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-4">Total Loss Value</div>
                <div className="text-4xl font-bold text-destructive">{inr(totalLoss)}</div>
                <div className="mt-2 text-xs text-muted-foreground">From {data?.items?.length} items</div>
              </div>
              
              <div className="surface-panel p-4">
                <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-4">By Reason</div>
                <div className="space-y-4">
                  {byReason.map((r: any) => (
                    <div key={r.label}>
                      <div className="flex justify-between text-sm mb-1">
                        <span className="font-medium">{r.label}</span>
                        <span className="font-semibold">{inr(r.amount)}</span>
                      </div>
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span>{r.count} item{r.count !== 1 ? 's' : ''}</span>
                        <span>{((r.amount / totalLoss) * 100).toFixed(1)}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
          )}

          {data?.adjustments?.length > 0 && <AdjustmentsSection data={data} />}
          </>
        )}
      </div>
    </>
  );
}

/**
 * Revised, Extra Amount and Less Amount, kept apart from losses so the loss total stays a
 * write-off figure. Each row's effect is signed: + billed more, − billed less.
 */
function AdjustmentsSection({ data }: { data: any }) {
  const rowLink = useRowLink();
  const rows: any[] = data.adjustments ?? [];
  const t = useTableTools<any>(
    rows,
    { Order: (a) => a.order?.order_no ?? "", Effect: { number: (a) => Number(a.effect), unit: "₹" }, Client: (a) => a.order?.client_name ?? "", What: (a) => a.description ?? "", Type: (a) => remarkLabel(a.type) },
    { more: (a) => `${a.order?.order_no ?? ""} ${a.reason ?? ""}`, placeholder: "Search order, client or reason" },
  );
  const byType = Object.entries((data.adjustments_by_type ?? {}) as Record<string, { count: number; amount: number }>);
  const net = Number(data.net_adjustment ?? 0);
  const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${inr(Math.abs(n))}`;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <section className="lg:col-span-2 surface-panel p-0 overflow-hidden">
        <div className="p-4 border-b">
          <h3 className="text-sm font-semibold uppercase tracking-wider">Adjustments</h3>
          <p className="mt-1 text-xs text-muted-foreground">Revised, Extra Amount and Less Amount. Not part of the loss total.</p>
          <div className="mt-3">{t.bar}</div>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order{t.filter("Order")} Client{t.filter("Client")}</TableHead>
              <TableHead>What{t.filter("What")}</TableHead>
              <TableHead>Type{t.filter("Type")}</TableHead>
              <TableHead className="text-right">Effect{t.filter("Effect")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.rows.length === 0 && <NoMatch cols={4} />}
            {t.rows.map((a) => (
              <TableRow key={a.key} {...rowLink(orderLink(a.order_id))}>
                <TableCell className="font-medium">
                  {a.order?.order_no || "Unknown"}
                  <div className="text-xs text-muted-foreground font-normal mt-0.5"><ClientName name={a.order?.client_name} /></div>
                </TableCell>
                <TableCell>
                  <div className="text-sm">{a.description}</div>
                  {a.scope === "line" && a.original_amount != null && (
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {a.type === "Revised" ? "Was" : "Line"} {inr(Number(a.original_amount))}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <span className="font-medium">{remarkLabel(a.type)}</span>
                  {a.reason && <div className="text-xs text-muted-foreground mt-0.5 max-w-[180px] truncate" title={a.reason}>{a.reason}</div>}
                </TableCell>
                <TableCell className={`text-right font-semibold tabular-nums ${a.effect < 0 ? "text-destructive" : a.effect > 0 ? "text-success" : ""}`}>
                  {signed(Number(a.effect))}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      <section className="space-y-4">
        <div className="surface-panel p-4">
          <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-4">Net adjustment</div>
          <div className={`text-4xl font-bold ${net < 0 ? "text-destructive" : net > 0 ? "text-success" : ""}`}>{signed(net)}</div>
          <div className="mt-2 text-xs text-muted-foreground">From {rows.length} change{rows.length === 1 ? "" : "s"}</div>
        </div>
        <div className="surface-panel p-4">
          <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-4">By Type</div>
          <div className="space-y-3">
            {byType.map(([type, t]) => (
              <div key={type} className="flex justify-between text-sm">
                <span className="font-medium">
                  {remarkLabel(type as any)} <span className="text-xs font-normal text-muted-foreground">· {t.count}</span>
                </span>
                <span className="font-semibold tabular-nums">{signed(t.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
