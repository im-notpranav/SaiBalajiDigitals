import { ClientName } from "@/components/common/ClientName";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, CheckCircle2, IndianRupee, Receipt, Wallet } from "lucide-react";
import { apiFetch } from "@/api/client";
import { listCloseRequests } from "@/api/billing";
import { KpiCard } from "@/components/kpi/KpiCard";
import { SectionHeading, formatCurrency, scrollToSection } from "./DashboardBits";
import { inr } from "@/lib/format";

/**
 * Top of the Admin's dashboard (role review D4, 2026-12-11): every approval waiting on the
 * Admin, then the money. A kind with nothing waiting is not shown (owner, 2026-12-30).
 */

interface AdminWaiting {
  waiting: { key: string; label: string; count: number; to: string }[];
  money: { billed_month: number; collected_month: number; overdue_count: number; overdue_total: number; overdue_clients: number };
}

const fetchAdminWaiting = () => apiFetch<AdminWaiting>("/dashboard/admin-waiting");
const CLOSE_SHORT_SECTION = "close-short-requests";

const useAdminWaiting = () => useQuery({ queryKey: ["admin-waiting"], queryFn: fetchAdminWaiting, refetchInterval: 60_000 });
/** How many decisions wait for the Admin, for the tab that lists them. */
export const useWaitingCount = () => (useAdminWaiting().data?.waiting ?? []).reduce((n, w) => n + w.count, 0);

export function AdminWaitingStrip() {
  const { data } = useAdminWaiting();
  const { data: closeShort = [] } = useQuery({ queryKey: ["close-requests", "Requested"], queryFn: () => listCloseRequests("Requested") });
  if (!data) return null;
  const waiting = data.waiting.filter((w) => w.count > 0);
  const total = waiting.reduce((s, w) => s + w.count, 0);

  if (total === 0 && closeShort.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-xl border bg-card px-3.5 py-3 text-sm text-muted-foreground">
        <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> Nothing waits for your decision.
      </p>
    );
  }
  return (
    <>
      <section aria-labelledby="waiting-heading">
        <SectionHeading id="waiting-heading" title={`Waiting on you (${total})`} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {waiting.map((w) => {
            const body = (
              <>
                <span className="text-2xl font-bold leading-none tabular-nums text-orange-600 dark:text-brand-orange">{w.count}</span>
                <span className="text-[13px] font-medium leading-tight">{w.label}</span>
              </>
            );
            const tile =
              "flex min-h-14 items-center gap-3 rounded-xl border border-brand-orange/40 bg-brand-orange/10 px-3.5 py-2.5 text-left transition-colors hover:bg-brand-orange/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
            // Close-short requests are decided on each order: the list below leads there.
            return w.key === "close_short" ? (
              <button key={w.key} type="button" className={tile} onClick={() => scrollToSection(CLOSE_SHORT_SECTION)}>
                {body}
              </button>
            ) : (
              <Link key={w.key} to={w.to} className={tile}>
                {body}
              </Link>
            );
          })}
        </div>
      </section>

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

/** The company's money this month, and what is overdue. */
export function AdminMoneyCards() {
  const { data } = useAdminWaiting();
  if (!data) return null;
  const m = data.money;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <KpiCard
        label="Overdue bills"
        value={formatCurrency(m.overdue_total)}
        icon={AlarmClock}
        accent={m.overdue_count > 0 ? "orange" : "success"}
        hint={
          m.overdue_count === 0
            ? "None past credit days"
            : `${m.overdue_count} ${m.overdue_count === 1 ? "bill" : "bills"}, ${m.overdue_clients} ${m.overdue_clients === 1 ? "client" : "clients"}`
        }
        cta="See the overdue bills"
        to="/admin/overdue-bills"
      />
      <KpiCard label="Billed this month" value={formatCurrency(m.billed_month)} icon={Receipt} accent="primary" />
      <KpiCard label="Collected this month" value={formatCurrency(m.collected_month)} icon={IndianRupee} accent="success" />
      <KpiCard
        label="Collected vs billed"
        value={m.billed_month > 0 ? `${Math.round((m.collected_month / m.billed_month) * 100)}%` : "—"}
        icon={Wallet}
        accent="info"
        hint="This month"
      />
    </div>
  );
}
