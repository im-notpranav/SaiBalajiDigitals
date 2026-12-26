import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, CalendarOff, HardHat, Truck, UserPlus } from "lucide-react";
import { fetchDailyBoard, todayIST } from "@/api/allocation";
import { fetchOverdueTasks } from "@/api/overdueTasks";
import { SectionHeading } from "@/components/dashboard/DashboardBits";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState } from "@/components/layout/PageStates";
import { LiveMap } from "@/components/tracking/LiveMap";
import { STAGE_ORDER, STAGE_STYLES } from "@/lib/order-stage";
import { cn } from "@/lib/utils";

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
  const failed = [board, overdue].find((q) => q.error && !q.data);

  return (
    <>
      <PageHeader title="Dashboard" description="Your team today, the orders running late, and where everyone is." crumbs={[{ label: "Dashboard" }]} />
      {failed && <ErrorState error={failed.error} onRetry={() => failed.refetch()} />}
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

      <section aria-labelledby="live-location">
        <SectionHeading id="live-location" title="Live location" description="Where pasters, helpers and drivers are while they are logged in." />
        <LiveMap />
      </section>
    </>
  );
}
