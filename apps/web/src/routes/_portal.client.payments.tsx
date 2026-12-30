import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FileSpreadsheet, FileText, IndianRupee, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { downloadStatement, fetchClientPayments, type ClientBill } from "@/api/clientPortal";
import { day } from "@/components/client-portal/ClientOrders";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/client/payments")({
  head: () => ({ meta: [{ title: "Payments — SBD BMS" }] }),
  component: ClientPaymentsPage,
});

const STATE: Record<ClientBill["state"], { label: string; cls: string }> = {
  due: { label: "To pay", cls: "bg-orange-500/15 text-orange-700 dark:text-orange-400" },
  part_paid: { label: "Part paid", cls: "bg-blue-500/15 text-blue-700 dark:text-blue-400" },
  paid: { label: "Paid", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
};

/** The client's own bills: total with tax, paid and balance. No line rates and no order value. */
function ClientPaymentsPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["client-portal", "payments"], queryFn: fetchClientPayments });
  const [all, setAll] = useState(false);
  const statement = useMutation({
    mutationFn: downloadStatement,
    onError: (e) => toast.error("Couldn't download the statement", { description: friendlyError(e) }),
  });
  if (isLoading) return <LoadingState label="Loading your bills…" />;
  if (!data) return <ErrorState title="Couldn't load your bills" error={error} onRetry={() => refetch()} />;
  const t = data.totals;
  const late = data.bills.filter((b) => b.overdue_days > 0);
  const overdue = late.reduce((s, b) => s + b.due, 0);
  const bills = all ? data.bills : data.bills.filter((b) => b.state !== "paid");
  return (
    <>
      <PageHeader
        title="Payments"
        description="Your bills from Sai Balaji Digitals, with what is paid and what is left. Amounts include tax."
        actions={
          t.pending > 0 && (
            <div className="flex flex-wrap gap-2">
              {([["pdf", "Statement PDF", FileText], ["xlsx", "Statement Excel", FileSpreadsheet]] as const).map(([f, label, Icon]) => (
                <Button key={f} variant={f === "pdf" ? "default" : "outline"} size="sm" disabled={statement.isPending} onClick={() => statement.mutate(f)}>
                  {statement.isPending && statement.variables === f ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Icon className="mr-1.5 h-4 w-4" aria-hidden />} {label}
                </Button>
              ))}
            </div>
          )
        }
      />
      {data.bills.length === 0 ? (
        <EmptyState icon={IndianRupee} title="No bills yet" description="A bill shows here once it is made." />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard label="Left to pay" value={inr(t.due)} hint={t.pending ? `On ${t.pending} ${t.pending === 1 ? "bill" : "bills"}` : "Nothing to pay"} accent="orange" />
            <KpiCard label="Overdue" value={inr(overdue)} hint={late.length ? `On ${late.length} ${late.length === 1 ? "bill" : "bills"}` : "Nothing is late"} accent={late.length ? "warning" : undefined} />
            <KpiCard label="Billed" value={inr(t.amount)} />
            <KpiCard label="Paid" value={inr(t.paid)} accent="info" />
          </div>
          <div className="inline-flex gap-1 rounded-md border p-1 text-sm">
            {[false, true].map((v) => (
              <button
                key={String(v)}
                type="button"
                aria-pressed={all === v}
                onClick={() => setAll(v)}
                className={cn("rounded px-3 py-1", all === v ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
              >
                {v ? `All bills (${data.bills.length})` : `To pay (${t.pending})`}
              </button>
            ))}
          </div>
          {bills.length === 0 ? (
            <EmptyState icon={IndianRupee} title="Nothing to pay" description="Every bill is paid." />
          ) : (
            <ul className="surface-panel divide-y">
              {bills.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 p-3 sm:p-4">
                  <div className="min-w-0 flex-1 basis-48">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">Bill {b.invoice_no}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATE[b.state].cls}`}>{STATE[b.state].label}</span>
                      {b.overdue_days > 0 && (
                        <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-400">
                          Overdue {b.overdue_days} {b.overdue_days === 1 ? "day" : "days"}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {day(b.billing_date)} · Order{" "}
                      <Link to="/client/orders" search={{ open: b.order_id }} className="font-medium text-primary hover:underline">
                        {b.order_no}
                      </Link>
                      {b.po_number ? ` · PO ${b.po_number}` : ""}
                      {b.due > 0 ? ` · Pay by ${day(b.due_on)}` : ""}
                    </p>
                  </div>
                  <dl className="grid grid-cols-3 gap-x-6 text-right text-sm tabular-nums">
                    <dt className="text-xs text-muted-foreground">Amount</dt>
                    <dt className="text-xs text-muted-foreground">Paid</dt>
                    <dt className="text-xs text-muted-foreground">Balance</dt>
                    <dd>{inr(b.amount)}</dd>
                    <dd>{inr(b.paid)}</dd>
                    <dd className={cn("font-semibold", b.due > 0 && "text-orange-600 dark:text-orange-400")}>{inr(b.due)}</dd>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
