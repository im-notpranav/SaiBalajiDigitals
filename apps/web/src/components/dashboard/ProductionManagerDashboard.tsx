import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AlarmClock, CalendarOff, ChevronRight, ClipboardPlus, Clock, HardHat, Truck, UserPlus } from "lucide-react";
import { addDays, fetchDailyBoard, fetchOvertime, todayIST } from "@/api/allocation";
import { fetchOverdueTasks } from "@/api/overdueTasks";
import { customJobsQuery } from "@/components/allocation/CustomJobs";
import { JobDialog } from "@/components/allocation/JobDialog";
import { usePrefetchJobLookups } from "@/components/allocation/jobLookups";
import { SectionHeading } from "@/components/dashboard/DashboardBits";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageTabs, usePageTab } from "@/components/common/PageTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { LiveMap } from "@/components/tracking/LiveMap";
import { STAGE_ORDER, STAGE_STYLES } from "@/lib/order-stage";
import { cn } from "@/lib/utils";

const TABS = ["today", "map"] as const;

/**
 * The Production Manager's home (owner, 2026-12-26): who is free, who is out, what is overdue and
 * at which stage, and where the field team is now. No money figures (D2).
 */
export function ProductionManagerDashboard() {
  const today = todayIST();
  const board = useQuery({
    queryKey: ["work-jobs", "board", today],
    queryFn: () => fetchDailyBoard(today),
    refetchInterval: 60_000,
  });
  const overdue = useQuery({ queryKey: ["overdue-tasks"], queryFn: fetchOverdueTasks, refetchInterval: 60_000 });
  const c = board.data?.counts;
  const orders = overdue.data?.orders;
  // What only this manager can clear: overtime and custom jobs field staff are waiting on.
  const otFilters = { from: addDays(today, -60), to: today, status: "PENDING" };
  const overtime = useQuery({ queryKey: ["overtime", "list", otFilters], queryFn: () => fetchOvertime(otFilters), refetchInterval: 60_000 });
  const custom = useQuery(customJobsQuery);
  const waiting = [
    { label: "Overtime to approve", n: overtime.data?.totals.pending ?? 0, to: "/admin/overtime", icon: Clock },
    { label: "Custom jobs to approve", n: custom.data?.waiting.length ?? 0, to: "/admin/jobs", icon: ClipboardPlus },
  ].filter((w) => w.n > 0);
  const [tab, setTab] = usePageTab(TABS);
  const [assigning, setAssigning] = useState(false);
  usePrefetchJobLookups();
  const failed = [board, overdue].find((q) => q.error && !q.data);

  return (
    <>
      <PageHeader title="Dashboard"
        actions={
          <Button className="rounded-xl" onClick={() => setAssigning(true)}>
            <ClipboardPlus className="mr-2 h-4 w-4" aria-hidden /> Assign work
          </Button>
        }
      />
      <JobDialog open={assigning} onClose={() => setAssigning(false)} />
      <PageTabs
        label="Dashboard"
        tabs={[
          { key: "today", label: "Today" },
          { key: "map", label: "Live Location" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "map" ? (
        <section aria-label="Live location">
          <p className="mb-3 text-sm text-muted-foreground">Where pasters, helpers and drivers are while they are logged in.</p>
          <LiveMap />
        </section>
      ) : (
      <>
      {failed && <ErrorState error={failed.error} onRetry={() => failed.refetch()} />}
      {waiting.length > 0 && (
        <div className="mb-4 grid gap-2 sm:grid-cols-2">
          {waiting.map((w) => (
            <Link key={w.to} to={w.to} className="flex items-center gap-3 rounded-xl border border-brand-orange/40 bg-brand-orange/10 p-3 transition-colors hover:bg-brand-orange/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <w.icon className="h-5 w-5 shrink-0 text-brand-orange" aria-hidden />
              <span className="flex-1 font-medium">{w.label}</span>
              <span className="text-xl font-bold tabular-nums text-brand-orange">{w.n}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          ))}
        </div>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="Free pasters" value={c?.free_pasters ?? "–"} icon={UserPlus} to="/admin/free-staff" cta="Give a job" />
        <KpiCard label="Allocated pasters" value={board.data?.busy.filter((p) => p.role === "PASTER").length ?? "–"} icon={HardHat} accent="orange" to="/admin/allocated-staff" cta="See jobs" />
        <KpiCard label="Jobs today" value={c?.jobs ?? "–"} icon={Truck} accent="info" to="/admin/board" cta="Daily Board" />
        <KpiCard label="On leave" value={c?.on_leave ?? "–"} icon={CalendarOff} to="/admin/leave" cta="Leave" />
        <KpiCard label="Overdue tasks" value={orders?.length ?? "–"} icon={AlarmClock} accent="orange" to="/admin/overdue-tasks" cta="Clear them" />
      </div>

      <section className="mb-6" aria-labelledby="overdue-stages">
        <SectionHeading id="overdue-stages" title="Overdue by stage" description="Orders more than 15 days old, and where each one is stuck." />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {STAGE_ORDER.filter((s) => s !== "completed").map((s) => (
            <Link
              key={s}
              to="/admin/overdue-tasks"
              search={{ stage: s }}
              className={cn("rounded-xl border p-3 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", STAGE_STYLES[s].bg, STAGE_STYLES[s].border)}
            >
              <span className="text-xs font-medium text-muted-foreground">{STAGE_STYLES[s].label}</span>
              <span className="block text-2xl font-bold tabular-nums">{orders ? orders.filter((o) => o.stage === s).length : "–"}</span>
            </Link>
          ))}
        </div>
      </section>

      </>
      )}
    </>
  );
}
