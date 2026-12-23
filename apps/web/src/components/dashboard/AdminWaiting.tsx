import { ClientName } from "@/components/common/ClientName";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, CheckCircle2, IndianRupee, Receipt, Wallet } from "lucide-react";
import { apiFetch } from "@/api/client";
import { listCloseRequests } from "@/api/billing";
import { KpiCard } from "@/components/kpi/KpiCard";
import { SectionHeading, formatCurrency, scrollToSection } from "./DashboardBits";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Top of the Admin's dashboard (role review D4, 2026-12-11): every approval waiting on the
 * Admin first, then the money.
 */

interface AdminWaiting {
  waiting: { key: string; label: string; count: number; to: string }[];
  money: { billed_month: number; collected_month: number; overdue_count: number; overdue_total: number; overdue_clients: number };
}

const fetchAdminWaiting = () => apiFetch<AdminWaiting>("/dashboard/admin-waiting");
const CLOSE_SHORT_SECTION = "close-short-requests";

export function AdminWaitingStrip() {
  const { data } = useQuery({ queryKey: ["admin-waiting"], queryFn: fetchAdminWaiting, refetchInterval: 60_000 });
  const { data: closeShort = [] } = useQuery({ queryKey: ["close-requests", "Requested"], queryFn: () => listCloseRequests("Requested") });
  if (!data) return null;
  const total = data.waiting.reduce((s, w) => s + w.count, 0);
  const m = data.money;

  return (
    <>
      <section className="surface-panel p-3 sm:p-4" aria-labelledby="waiting-heading">
        <SectionHeading
          id="waiting-heading"
          title="Waiting on you"
          description={total === 0 ? "Nothing waits for your decision." : `${total} ${total === 1 ? "decision waits" : "decisions wait"} for you. Click one to act on it.`}
        />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {data.waiting.map((w) => {
            const body = (
              <>
                <span className={cn("text-2xl font-bold tabular-nums", w.count === 0 && "text-muted-foreground")}>{w.count}</span>
                <span className="text-xs text-muted-foreground">{w.label}</span>
              </>
            );
            const tile = cn(
              "flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              w.count > 0 ? "border-warning/50 bg-warning/5" : "opacity-70",
            );
            // Close-short requests are decided on each order: the list below leads there.
            return w.key === "close_short" ? (
              <button key={w.key} type="button" className={tile} onClick={() => scrollToSection(CLOSE_SHORT_SECTION)} disabled={w.count === 0}>
                {body}
              </button>
            ) : (
              <Link key={w.key} to={w.to} className={tile}>
                {body}
              </Link>
            );
          })}
        </div>
        {total === 0 && (
          <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> All clear.
          </p>
        )}
      </section>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiCard
          label="Overdue bills"
          value={formatCurrency(m.overdue_total)}
          icon={AlarmClock}
          accent={m.overdue_count > 0 ? "warning" : "success"}
          hint={
            m.overdue_count === 0
              ? "No bill is past the client's credit days"
              : `${m.overdue_count} ${m.overdue_count === 1 ? "bill" : "bills"} from ${m.overdue_clients} ${m.overdue_clients === 1 ? "client" : "clients"}, past credit days`
          }
          cta="See them"
          to="/admin/overdue-bills"
        />
        <KpiCard label="Billed this month" value={formatCurrency(m.billed_month)} icon={Receipt} accent="primary" hint="Bills dated this month" />
        <KpiCard label="Collected this month" value={formatCurrency(m.collected_month)} icon={IndianRupee} accent="success" hint="Payments received this month" />
        <KpiCard
          label="Collected vs billed"
          value={m.billed_month > 0 ? `${Math.round((m.collected_month / m.billed_month) * 100)}%` : "—"}
          icon={Wallet}
          accent="info"
          hint="This month's payments against this month's bills"
        />
      </div>

      {closeShort.length > 0 && (
        <section id={CLOSE_SHORT_SECTION} className="surface-panel mt-6 scroll-mt-20 p-3 sm:p-4" aria-labelledby="close-short-heading">
          <SectionHeading id="close-short-heading" title="Close-short requests" description="Accounts asks to close these orders below their value. Open one to approve or refuse." />
          <ul className="grid gap-2">
            {closeShort.map((r) => (
              <li key={r.id}>
                <Link
                  to="/admin/orders/$id"
                  params={{ id: String(r.order_id) }}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm hover:bg-muted/40"
                >
                  <span className="min-w-0">
                    <span className="font-mono font-semibold">{r.order?.order_no ?? `Order ${r.order_id}`}</span>
                    <span className="ml-2 text-muted-foreground"><ClientName name={r.order?.client_name} /></span>
                    <span className="block text-xs text-muted-foreground">
                      {r.requester?.name ?? "Accounts"}: {r.reason}
                    </span>
                  </span>
                  <span className="whitespace-nowrap font-semibold text-destructive">{inr(r.short_amount)} short</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
