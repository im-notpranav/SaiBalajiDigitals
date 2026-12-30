import { BranchTag } from "@/components/orders/BranchTag";
import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { fetchOverdueReport } from "@/api/dashboard";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { AlarmClock, CheckCircle2 } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/orders/StatusBadge";
import { inr } from "@/lib/format";
import { format } from "date-fns";
import { useRowLink } from "@/hooks/useRowLink";

export const Route = createFileRoute("/_portal/admin/overdue")({
  head: () => ({ meta: [{ title: "Overdue Orders — SBD BMS" }] }),
  validateSearch: (search: Record<string, unknown>): { days?: number } => {
    const days = Number(search.days);
    return { days: Number.isInteger(days) && days >= 0 && search.days != null ? days : undefined };
  },
  component: OverduePage,
});

function OverduePage() {
  const rowLink = useRowLink();
  const { days = 5 } = Route.useSearch();
  const [daysInput, setDaysInput] = useState(String(days));
  const [threshold, setThreshold] = useState(days);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["overdue-report", threshold],
    queryFn: () => fetchOverdueReport(threshold),
  });

  const t = useTableTools(
    data?.orders,
    { Order: (o) => o.order_no, Value: { number: (o) => Number(o.total_amount ?? 0), unit: "₹" }, Client: (o) => o.client_name, "Stuck at": (o) => o.stage, Days: { number: (o) => o.days_in_stage, unit: "days" } },
    { more: (o) => o.order_no, placeholder: "Search order, client or stage" },
  );

  const apply = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Math.max(0, Math.floor(Number(daysInput) || 0));
    setThreshold(n);
  };

  const byStage = data ? Object.entries(data.by_stage) : [];

  return (
    <>
      <PageHeader
        title="Overdue Orders"
        description="Open orders stuck too long at one stage."
        crumbs={[{ label: "Money" }, { label: "Reports" }, { label: "Overdue" }]}
      />

      <div className="space-y-4">
        <section className="surface-panel p-3 sm:p-4">
          <form onSubmit={apply} className="flex flex-col sm:flex-row gap-4 items-end">
            <div className="flex-1 w-full space-y-2 max-w-xs">
              <label htmlFor="overdue-days" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <AlarmClock className="w-3.5 h-3.5" /> Stuck for more than (days)
              </label>
              <Input id="overdue-days" type="number" inputMode="numeric" min={0} value={daysInput} onChange={(e) => setDaysInput(e.target.value)} required />
            </div>
            <Button type="submit" className="w-full sm:w-auto">Update</Button>
          </form>
        </section>

        {isLoading ? (
          <LoadingState label="Loading overdue orders…" />
        ) : error ? (
          <ErrorState title="Couldn't load the report" error={error} onRetry={() => refetch()} />
        ) : data && data.orders.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="All on track"
            description={`No orders stuck for more than ${data.threshold} day${data.threshold === 1 ? "" : "s"}.`}
          />
        ) : (
          <div className="grid gap-6 lg:grid-cols-3">
            <section className="lg:col-span-2 surface-panel p-0 overflow-hidden">
              <div className="p-4 border-b flex items-center justify-between">
                <h3 className="text-sm font-semibold uppercase tracking-wider">Stuck Orders</h3>
                <span className="text-xs text-muted-foreground">{data?.count} overdue</span>
              </div>
              <div className="border-b p-3">{t.bar}</div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order{t.filter("Order")} Client{t.filter("Client")}</TableHead>
                    <TableHead>Stuck At{t.filter("Stuck at")}</TableHead>
                    <TableHead className="text-right">Days{t.filter("Days")}</TableHead>
                    <TableHead className="text-right">Value{t.filter("Value")}</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {t.rows.length === 0 && <NoMatch cols={5} />}
                  {t.rows.map((o) => (
                    <TableRow key={o.id} {...rowLink({ to: "/admin/orders/$id", params: { id: String(o.id) } })}>
                      <TableCell className="font-medium">
                        {o.order_no}<BranchTag of={o} />
                        <div className="text-xs text-muted-foreground font-normal mt-0.5"><ClientName name={o.client_name} /></div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <StatusBadge status={o.status} />
                          <span className="text-xs text-muted-foreground">{o.stage}</span>
                          <span className="text-[10px] text-muted-foreground">since {format(new Date(o.stage_since), "MMM d")}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className={`font-semibold ${o.days_in_stage >= 10 ? "text-destructive" : "text-amber-600 dark:text-amber-500"}`}>
                          {o.days_in_stage}D
                        </span>
                      </TableCell>
                      <TableCell className="text-right">{inr(o.total_amount || 0)}</TableCell>
                      <TableCell className="text-right">
                        <Link
                          to="/admin/orders/$id"
                          params={{ id: String(o.id) }}
                          className={buttonVariants({ size: "sm", variant: "ghost" })}
                        >
                          View
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>

            <section className="space-y-4">
              <div className="surface-panel p-4">
                <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-1">Overdue</div>
                <div className="text-4xl font-bold text-destructive">{data?.count}</div>
                <div className="mt-2 text-xs text-muted-foreground">stuck &gt; {data?.threshold} days</div>
              </div>

              <div className="surface-panel p-4">
                <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-4">By Stage</div>
                <div className="space-y-3">
                  {byStage.map(([stage, count]) => (
                    <div key={stage} className="flex justify-between text-sm">
                      <span className="text-muted-foreground">{stage}</span>
                      <span className="font-semibold">{count as number}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </>
  );
}
