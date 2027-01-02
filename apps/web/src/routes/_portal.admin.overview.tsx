import type { ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import {
  AlertTriangle,
  ArrowRight,
  Eye,
  HardHat,
  IndianRupee,
  TrendingUp,
  Truck,
  Wallet,
} from "lucide-react";
import { fetchOpsHeadOverview } from "@/api/dashboard";
import { JOB_STATUS_LABELS, type WorkJobStatus } from "@/api/allocation";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { SectionHeading } from "@/components/dashboard/DashboardBits";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/lib/auth-store";
import { inr } from "@/lib/format";
import { useFy } from "@/lib/fy";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/admin/overview")({
  head: () => ({ meta: [{ title: "Overview — SBD BMS" }] }),
  component: OpsHeadOverview,
});

/**
 * The Operations Head's home (change list 2026-12-12 C4): the order pipeline, the money, today's
 * field work and what waits on each team, with how long, on one page. View only: every figure opens the page
 * that holds the detail, where nothing can be changed either. A Branch Manager gets the same page for the
 * own branch (owner, 2027-01-02).
 */
function OpsHeadOverview() {
  const fy = useFy();
  const { user } = useAuth();
  const manager = user?.role === "BRANCH_MANAGER";
  const title = !manager ? "Overview" : user?.branch ? `${user.branch.name} Branch Overview` : "Branch Overview";
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["ops-head-overview"],
    queryFn: fetchOpsHeadOverview,
    refetchInterval: 60_000,
  });

  const header = (
    <PageHeader
      title={title}
      description={
        manager
          ? `Everything moving in your branch, ${fy.label}. Approvals are made by the Admin in head office.`
          : `Everything moving across the business, ${fy.label}. You can open every page; changes and approvals stay with the Admin and the teams.`
      }
      crumbs={[{ label: title }]}
      actions={
        <Badge variant="outline" className="gap-1.5 rounded-lg px-2.5 py-1 text-xs">
          <Eye className="h-3.5 w-3.5" /> View only
        </Badge>
      }
    />
  );

  if (isLoading)
    return (
      <>
        {header}
        <LoadingState label="Loading the overview…" />
      </>
    );
  if (error || !data)
    return (
      <>
        {header}
        <ErrorState error={error} onRetry={() => refetch()} />
      </>
    );

  const m = data.money;
  const openOrders = data.pipeline
    .filter((p) => p.status !== "PaymentReceived" && p.status !== "Completed")
    .reduce((s, p) => s + p.count, 0);
  // A queue with nothing in it says nothing: only what waits is listed.
  const queues = data.queues.map((q) => ({ ...q, items: q.items.filter((w) => w.count > 0) })).filter((q) => q.items.length > 0);
  const waitingTotal = data.queues.flatMap((q) => q.items).reduce((s, w) => s + w.count, 0);
  const onLeave = data.field_today.on_leave;
  const leaveNote = onLeave ? ` ${onLeave} on leave.` : "";
  const liveJobs = data.field_today.jobs
    .filter((j) => j.status !== "CANCELLED" && j.status !== "COMPLETED")
    .reduce((s, j) => s + j.count, 0);
  const people = data.field_today.people_out;

  return (
    <div className="space-y-4">
      {header}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Open orders"
          value={openOrders}
          hint={fy.label}
          icon={TrendingUp}
          accent="primary"
          to="/admin/orders"
        />
        <KpiCard
          label="Billed this month"
          value={inr(m.billed_month)}
          icon={IndianRupee}
          accent="info"
          to="/admin/reports"
        />
        <KpiCard
          label="Collected this month"
          value={inr(m.collected_month)}
          icon={Wallet}
          accent="success"
          to="/admin/reports"
        />
        <KpiCard
          label="Overdue bills"
          value={inr(m.overdue_total)}
          hint={`${m.overdue_count} ${m.overdue_count === 1 ? "bill" : "bills"} · ${m.overdue_clients} ${m.overdue_clients === 1 ? "client" : "clients"}`}
          icon={AlertTriangle}
          accent="warning"
          to="/admin/overdue-bills"
        />
      </div>

      <section className="surface-panel p-3 sm:p-4" aria-labelledby="pipeline-heading">
        <SectionHeading
          id="pipeline-heading"
          title="Order pipeline"
          description={`Every order of ${fy.label}, by where it stands.`}
        />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {data.pipeline.map((p) => (
            <Link
              key={p.status}
              to="/admin/orders"
              className="flex flex-col gap-1 rounded-xl border p-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "text-2xl font-bold tabular-nums",
                  p.count === 0 && "text-muted-foreground",
                )}
              >
                {p.count}
              </span>
              <span className="text-xs text-muted-foreground">{p.label}</span>
            </Link>
          ))}
        </div>
        <Link
          to="/admin/tracker"
          className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
        >
          Production Tracker <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="surface-panel p-3 sm:p-4" aria-labelledby="field-heading">
          <SectionHeading
            id="field-heading"
            title="Field work today"
            description={
              (liveJobs === 0
                ? "No team is out today."
                : `${liveJobs} ${liveJobs === 1 ? "job" : "jobs"} on today, ${people} ${people === 1 ? "person" : "people"} out.`) +
              leaveNote
            }
          />
          <ul className="divide-y rounded-xl border">
            {data.field_today.jobs.map((j) => (
              <li key={j.status} className="flex items-center justify-between px-3 py-2 text-sm">
                <span className="flex items-center gap-2">
                  {j.status === "STARTED" ? (
                    <Truck className="h-4 w-4 text-primary" />
                  ) : (
                    <HardHat className="h-4 w-4 text-muted-foreground" />
                  )}
                  {JOB_STATUS_LABELS[j.status as WorkJobStatus] ?? j.status}
                </span>
                <span
                  className={cn(
                    "font-semibold tabular-nums",
                    j.count === 0 && "text-muted-foreground",
                  )}
                >
                  {j.count}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex gap-4 text-sm">
            <Link
              to="/admin/board"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Daily Board <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/admin/jobs"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Field Jobs <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>

        <section className="surface-panel p-3 sm:p-4" aria-labelledby="waiting-heading">
          <SectionHeading
            id="waiting-heading"
            title="Waiting"
            description={
              waitingTotal === 0
                ? "Nothing waits on anyone."
                : `${waitingTotal} ${waitingTotal === 1 ? "item waits" : "items wait"} across the teams. The age is the oldest one's.`
            }
          />
          <div className="space-y-4">
            {queues.map((q) => (
              <div key={q.who}>
                <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {q.who}
                </h3>
                <ul className="divide-y rounded-xl border">
                  {q.items.map((w) => (
                    <li key={w.key}>
                      <WaitingLine to={manager && HEAD_OFFICE_ONLY.test(w.to) ? null : w.to}>
                        <span>{w.label}</span>
                        <span className="flex shrink-0 items-center gap-2">
                          {w.count > 0 && w.oldest && (
                            <span className="text-xs text-muted-foreground">
                              oldest {formatDistanceToNowStrict(new Date(w.oldest))}
                            </span>
                          )}
                          <span
                            className={cn(
                              "font-semibold tabular-nums",
                              w.count > 0 ? "text-warning-foreground" : "text-muted-foreground",
                            )}
                          >
                            {w.count}
                          </span>
                        </span>
                      </WaitingLine>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

/** Pages where head office decides. A Branch Manager sees how much waits there and cannot open them. */
const HEAD_OFFICE_ONLY = /^\/admin\/(approvals|master-library)/;

function WaitingLine({ to, children }: { to: string | null; children: ReactNode }) {
  const line = "flex items-center justify-between gap-3 px-3 py-2 text-sm";
  if (!to) return <div className={line}>{children}</div>;
  return (
    <Link to={to} className={cn(line, "transition-colors hover:bg-muted/40")}>
      {children}
    </Link>
  );
}
