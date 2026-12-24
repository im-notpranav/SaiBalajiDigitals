import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { BellRing } from "lucide-react";
import { useRemindCsms } from "@/components/billing/BillRequests";
import { Button } from "@/components/ui/button";
import type { UserRole } from "@/lib/auth-store";
import type { AccountantDashboardData } from "@/api/dashboard";
import { ClientName } from "@/components/common/ClientName";
import { shortcutsFor } from "@/components/layout/Sidebar";
import { formatCurrency } from "@/components/dashboard/DashboardBits";
import { cn } from "@/lib/utils";

/** The money panels of the accountant's dashboard, and the module shortcuts (owner, 2026-12-22). */

/** One tile per module of the role's menu, with how much waits there. */
export function ModuleShortcuts({ role, counts = {} }: { role: UserRole; counts?: Record<string, number | undefined> }) {
  return (
    <nav aria-label="Modules" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {shortcutsFor(role).map((m, i) => {
        const Icon = m.icon;
        const orange = i % 2 === 1;
        return (
          <Link
            key={m.to}
            to={m.to}
            className="group flex min-h-11 items-center gap-2.5 rounded-xl border bg-card p-3 text-sm font-medium shadow-soft transition-colors hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white", orange ? "bg-orange-500" : "bg-blue-500")}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 leading-tight">{m.label}</span>
            {!!counts[m.to] && <span className="shrink-0 rounded-full bg-orange-500/15 px-1.5 text-[11px] font-semibold tabular-nums text-orange-700 dark:text-orange-400">{counts[m.to]}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

function Panel({ title, total, children }: { title: string; total?: string; children: ReactNode }) {
  return (
    <section className="surface-panel flex flex-col p-4">
      <h2 className="mb-3 flex items-baseline justify-between gap-2 text-sm font-semibold">
        {title}
        {total && <span className="tabular-nums text-muted-foreground">{total}</span>}
      </h2>
      {children}
    </section>
  );
}

const None = ({ children }: { children: ReactNode }) => <p className="my-auto py-6 text-center text-sm text-muted-foreground">{children}</p>;

const BANDS = [
  { key: "not_due", label: "Not due", cls: "bg-blue-500" },
  { key: "d30", label: "1 to 30 days late", cls: "bg-orange-300" },
  { key: "d60", label: "31 to 60 days late", cls: "bg-orange-500" },
  { key: "over60", label: "Over 60 days late", cls: "bg-orange-700" },
] as const;

export function AgeingPanel({ ageing }: { ageing: AccountantDashboardData["ageing"] }) {
  const total = BANDS.reduce((s, b) => s + ageing[b.key], 0);
  return (
    <Panel title="Money to collect" total={formatCurrency(total)}>
      {total <= 0 ? (
        <None>Every bill is paid.</None>
      ) : (
        <>
          <div className="mb-3 flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden>
            {BANDS.filter((b) => ageing[b.key] > 0).map((b) => (
              <span key={b.key} className={b.cls} style={{ flexGrow: ageing[b.key], flexBasis: 4 }} />
            ))}
          </div>
          <dl className="space-y-1.5 text-sm">
            {BANDS.map((b) => (
              <div key={b.key} className="flex items-center gap-2">
                <span className={cn("h-2.5 w-2.5 rounded-sm", b.cls)} aria-hidden />
                <dt className="flex-1 text-muted-foreground">{b.label}</dt>
                <dd className="font-medium tabular-nums">{formatCurrency(ageing[b.key])}</dd>
              </div>
            ))}
          </dl>
          <Link to="/accountant/bills" className="mt-3 text-xs font-medium text-primary hover:underline">
            Open Receivables
          </Link>
        </>
      )}
    </Panel>
  );
}

export function WaitingCsmsPanel({ rows }: { rows: AccountantDashboardData["not_requested"] }) {
  const remind = useRemindCsms();
  return (
    <Panel title="Bills not requested by CSMs" total={rows.length ? String(rows.reduce((s, r) => s + r.count, 0)) : undefined}>
      {rows.length === 0 ? (
        <None>Every bill is requested.</None>
      ) : (
        <ul className="max-h-56 divide-y overflow-y-auto text-sm">
          {rows.map((r) => (
            <li key={r.csm_id}>
              <Link to="/accountant/billing" search={{ view: "unasked", csm: r.csm_id }} className="flex items-center gap-2 rounded-md px-1 py-2 hover:bg-muted/40">
                <span className="min-w-0 flex-1 truncate font-medium">{r.csm_name}</span>
                <span className="tabular-nums">{r.count} {r.count === 1 ? "bill" : "bills"}</span>
                <span className={cn("w-20 text-right text-xs tabular-nums", r.oldest_days > 3 ? "font-semibold text-orange-600 dark:text-orange-400" : "text-muted-foreground")}>
                  {r.oldest_days === 0 ? "today" : `${r.oldest_days} days`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <Button size="sm" variant="outline" className="mt-3 self-start" disabled={remind.isPending} onClick={() => remind.mutate(undefined)}>
          <BellRing aria-hidden /> Remind all CSMs
        </Button>
      )}
    </Panel>
  );
}

export function AdvancesPanel({ rows, total }: { rows: AccountantDashboardData["advances"]; total: number }) {
  return (
    <Panel title="Advances not billed yet" total={rows.length ? formatCurrency(total) : undefined}>
      {rows.length === 0 ? (
        <None>No advance is waiting for a bill.</None>
      ) : (
        <ul className="max-h-56 divide-y overflow-y-auto text-sm">
          {rows.map((r) => (
            <li key={r.id}>
              <Link to="/accountant/payments/$id" params={{ id: String(r.id) }} className="flex items-center gap-2 rounded-md px-1 py-2 hover:bg-muted/40">
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-xs font-medium text-primary">{r.order_no}</span>
                  <span className="block truncate text-xs text-muted-foreground"><ClientName name={r.client_name} /></span>
                </span>
                <span className="font-medium tabular-nums">{formatCurrency(r.amount)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
