import { ClientName, useShortClient } from "@/components/common/ClientName";
import { ClearColumnFilters, useColumnFilters } from "@/components/common/ColumnFilter";
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import type { LucideIcon } from "lucide-react";
import {
  CalendarDays,
  ClipboardList,
  Factory,
  Hourglass,
  PackageCheck,
  PauseCircle,
  Route as RouteIcon,
  Search,
  Truck,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { LinkRow } from "@/components/orders/LinkRow";
import { AgingBadge, FilterChip, ScrollTable, STAGE_AGING } from "@/components/dashboard/DashboardBits";
import { JobDialog } from "@/components/allocation/JobDialog";
import { ReadyToAssign } from "@/components/allocation/ReadyToAssign";
import { usePrefetchJobLookups } from "@/components/allocation/jobLookups";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { isViewOnly, useAuth } from "@/lib/auth-store";

export type TrackerStage = "WAITING" | "IN_PRODUCTION" | "READY" | "OUT_FOR_INSTALL" | "AWAITING_CSM";

export interface TrackerOrder {
  id: number;
  order_no: string;
  client_name: string;
  csm: { id: number; name: string | null };
  date: string | null;
  stage: TrackerStage;
  stage_label: string;
  /** When the order reached this stage, as near as the records tell. */
  since: string | null;
  /** Days in this stage, or null when the start is not known. */
  days: number | null;
  /** Who the order waits on: operators, the field team, or the CSM. */
  holder: string;
  on_hold: boolean;
  stores_total: number;
  stores_installed: number;
  locations: string;
  /** Field jobs still to run on the order: assigned, started or on hold. */
  open_jobs: number;
}

export interface TrackerData {
  orders: TrackerOrder[];
  counts: Record<TrackerStage, number>;
  stages: { key: TrackerStage; label: string }[];
}

export const fetchProductionTracker = () => apiFetch<TrackerData>("/production-tracker");

/** Each stage's icon and colour, the same on its tile and on its badge in the table. */
const STAGE_LOOK: Record<TrackerStage, { icon: LucideIcon; tone: string }> = {
  WAITING: { icon: Hourglass, tone: "border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-300" },
  IN_PRODUCTION: { icon: Factory, tone: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300" },
  READY: { icon: PackageCheck, tone: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  OUT_FOR_INSTALL: { icon: Truck, tone: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  AWAITING_CSM: { icon: UserCheck, tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
};

const TH = "px-4 py-2.5 font-medium text-muted-foreground";

/**
 * Stages where every store still to install is printed, so a team can be booked (owner,
 * 2026-12-12: no field job before production is done). An order sits at its least advanced
 * store, so from Ready on, all of its open stores are printed.
 */
const ASSIGNABLE: TrackerStage[] = ["READY", "OUT_FOR_INSTALL", "AWAITING_CSM"];

/**
 * The Production Manager's way into Work Allocation from his home page (owner, 2026-12-12):
 * book one team, plan a day of several orders, or open the board and grid.
 */
function AllocationShortcuts({ readyCount, onAssign }: { readyCount: number; onAssign: () => void }) {
  const tile =
    "flex items-center gap-3 rounded-2xl border bg-card p-3 text-left shadow-soft transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:p-4";
  const icon = "shrink-0 rounded-xl border p-2";
  return (
    <section aria-label="Work allocation shortcuts" className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <button type="button" onClick={onAssign} className={cn(tile, "border-primary/40 bg-primary/5")}>
        <span className={cn(icon, "border-primary/30 bg-primary/10 text-primary")}>
          <UserPlus className="h-5 w-5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold">Assign work</span>
          <span className="block text-xs text-muted-foreground">
            {readyCount ? `${readyCount} printed order${readyCount === 1 ? "" : "s"} need a team` : "Book a team for one order"}
          </span>
        </span>
      </button>
      <Link to="/admin/route-plan" className={tile}>
        <span className={cn(icon, "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300")}>
          <RouteIcon className="h-5 w-5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold">Bulk assign</span>
          <span className="block text-xs text-muted-foreground">Route plan: several orders, one team</span>
        </span>
      </Link>
      <Link to="/admin/board" className={tile}>
        <span className={cn(icon, "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400")}>
          <ClipboardList className="h-5 w-5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold">Daily board</span>
          <span className="block text-xs text-muted-foreground">Who works where today</span>
        </span>
      </Link>
      <Link to="/admin/grid" className={tile}>
        <span className={cn(icon, "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400")}>
          <CalendarDays className="h-5 w-5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold">Weekly grid</span>
          <span className="block text-xs text-muted-foreground">The team's week at a glance</span>
        </span>
      </Link>
    </section>
  );
}

/**
 * The Production Tracker (role review D2, 2026-12-11): every active order between production start
 * and installation, at its least advanced store, with how long it has sat there and who it waits
 * on. It is the Production Manager's home page, and the Admin may open it too. No money figures.
 */
export function ProductionTracker({ crumbs }: { crumbs: { label: string; to?: string }[] }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["production-tracker"],
    queryFn: fetchProductionTracker,
    refetchInterval: 60_000,
  });
  const [stage, setStage] = useState<TrackerStage | null>(null);
  const [q, setQ] = useState("");
  /** A new field job being booked: for an order (a row's or the ready list's button), or blank. */
  const [assign, setAssign] = useState<{ orderNo?: string } | null>(null);
  // The Operations Head sees who is booked but books nobody (change list 2026-12-12 C).
  const canAssign = !isViewOnly(useAuth().user?.role);
  usePrefetchJobLookups(canAssign);

  const short = useShortClient();
  const searched = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.orders ?? []).filter(
      (o) =>
        (!stage || o.stage === stage) &&
        (!needle ||
          o.order_no.toLowerCase().includes(needle) ||
          o.client_name.toLowerCase().includes(needle) ||
          short(o.client_name).toLowerCase().includes(needle) ||
          (o.csm.name ?? "").toLowerCase().includes(needle)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- short changes only as names load
  }, [data, stage, q]);
  const cols = useColumnFilters(searched, {
    order: (o) => o.order_no,
    client: (o) => short(o.client_name),
    csm: (o) => o.csm.name ?? "",
    stage: (o) => [o.stage_label, ...(o.on_hold ? ["On hold"] : [])],
    stores: (o) => `${o.stores_installed} of ${o.stores_total} installed`,
    locations: (o) => o.locations || "",
    days: (o) => (o.days == null ? "Not known" : `${o.days} ${o.days === 1 ? "day" : "days"}`),
    holder: (o) => o.holder,
    team: (o) => (o.open_jobs > 0 ? `${o.open_jobs} booked` : canAssign && !ASSIGNABLE.includes(o.stage) ? "After printing" : "No team yet"),
  });
  const shown = cols.filtered;

  const stageLabel = (key: TrackerStage) => data?.stages.find((s) => s.key === key)?.label ?? key;

  return (
    <>
      <PageHeader
        title="Production Tracker"
        description="Every active order from production start to installation: where it stands, for how long, and who it waits on."
        crumbs={crumbs}
      />
      {canAssign && (
        <AllocationShortcuts
          readyCount={(data?.orders ?? []).filter((o) => o.stage === "READY" && o.open_jobs === 0 && !o.on_hold).length}
          onAssign={() => setAssign({})}
        />
      )}
      {isLoading ? (
        <LoadingState label="Loading the tracker…" />
      ) : !data ? (
        <ErrorState title="Couldn't load the tracker" error={error} onRetry={() => refetch()} />
      ) : data.orders.length === 0 ? (
        <EmptyState
          icon={Factory}
          title="Nothing in progress"
          description="No active order is between production start and installation right now."
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
            {data.stages.map((s) => {
              const look = STAGE_LOOK[s.key];
              const Icon = look.icon;
              const active = stage === s.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStage(active ? null : s.key)}
                  className={cn(
                    "flex h-full flex-col rounded-2xl border bg-card p-4 text-left shadow-soft transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    active && "border-primary ring-2 ring-primary/40",
                  )}
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="pt-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground sm:text-xs">
                      {s.label}
                    </span>
                    <span className={cn("shrink-0 rounded-xl border p-2", look.tone)}>
                      <Icon className="h-4 w-4" aria-hidden />
                    </span>
                  </span>
                  <span className="mt-2 text-2xl font-bold tabular-nums tracking-tight sm:text-3xl">
                    {data.counts[s.key] ?? 0}
                  </span>
                  <span className="mt-auto pt-2 text-xs font-medium text-primary">
                    {active ? "Showing these, tap to clear" : "Show these"}
                  </span>
                </button>
              );
            })}
          </div>

          {canAssign && (
            <div className="mt-6">
              <ReadyToAssign onAssign={(orderNo) => setAssign({ orderNo })} />
            </div>
          )}

          <div className="mt-8">
            <h2 className="text-sm font-semibold">Order tracking</h2>
            <p className="text-xs text-muted-foreground">
              Where each order stands. A team can be booked once its printing is done (Ready for install onwards), or at once on a store marked direct install.
            </p>
          </div>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Search the tracker"
                placeholder="Order no, client or CSM"
                className="pl-9"
              />
            </div>
            <ClearColumnFilters active={cols.active} onClear={cols.clear} />
            {stage && <FilterChip label={stageLabel(stage)} onClear={() => setStage(null)} />}
            <p className="text-xs text-muted-foreground sm:ml-auto">
              Days in stage: amber after {STAGE_AGING.warn}, red after {STAGE_AGING.severe}.
            </p>
          </div>

          <div className="mt-4 overflow-hidden rounded-xl border">
            {shown.length === 0 ? (
              <EmptyState bare title="No orders match" description="Try another search, or clear the filters." />
            ) : (
              <ScrollTable label="Orders in progress">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/30">
                      <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Order{cols.filter("order", "Order")}</th>
                      <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>
                        Client{cols.filter("client", "Client")} <span className="ml-2">CSM</span>{cols.filter("csm", "CSM")}
                      </th>
                      <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Stage{cols.filter("stage", "Stage")}</th>
                      {/* A phone shows Order, Client, Stage, In stage and Team; stores move under Stage. */}
                      <th scope="col" className={cn(TH, "whitespace-nowrap hidden text-left sm:table-cell")}>Stores{cols.filter("stores", "Stores")}</th>
                      <th scope="col" className={cn(TH, "whitespace-nowrap hidden text-left sm:table-cell")}>Locations{cols.filter("locations", "Locations")}</th>
                      <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>In stage{cols.filter("days", "In stage")}</th>
                      <th scope="col" className={cn(TH, "whitespace-nowrap hidden text-left sm:table-cell")}>Waiting on{cols.filter("holder", "Waiting on")}</th>
                      <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Team{cols.filter("team", "Team")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((o) => {
                      const look = STAGE_LOOK[o.stage];
                      return (
                        <LinkRow
                          key={o.id}
                          to="/admin/orders/$id"
                          params={{ id: String(o.id) }}
                          className="border-b transition-colors last:border-0 hover:bg-muted/40"
                        >
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <Link
                              to="/admin/orders/$id"
                              params={{ id: String(o.id) }}
                              className="font-mono text-xs font-medium text-primary hover:underline"
                            >
                              {o.order_no}
                            </Link>
                            {o.date && (
                              <span className="block text-[11px] text-muted-foreground">
                                {format(new Date(o.date), "dd MMM yyyy")}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <ClientName name={o.client_name} />
                            <span className="block text-[11px] text-muted-foreground">CSM: {o.csm.name ?? "Not set"}</span>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="outline" className={cn("whitespace-nowrap text-[11px]", look.tone)}>
                                {o.stage_label}
                              </Badge>
                              {o.on_hold && (
                                <Badge
                                  variant="outline"
                                  className="gap-1 whitespace-nowrap border-red-500/30 bg-red-500/10 text-[11px] text-red-600 dark:text-red-400"
                                >
                                  <PauseCircle className="h-3 w-3" aria-hidden /> On hold
                                </Badge>
                              )}
                            </div>
                            <span className="mt-1 block text-[11px] tabular-nums text-muted-foreground sm:hidden">
                              {o.stores_installed} of {o.stores_total} installed
                            </span>
                          </td>
                          <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs tabular-nums sm:table-cell">
                            {o.stores_installed} of {o.stores_total} installed
                          </td>
                          <td className="hidden max-w-[14rem] px-4 py-2.5 text-xs text-muted-foreground sm:table-cell">
                            {o.locations || "Not set"}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            {o.days != null ? (
                              <>
                                <AgingBadge days={o.days} thresholds={STAGE_AGING} />
                                {o.since && (
                                  <span className="block text-[11px] text-muted-foreground">
                                    since {format(new Date(o.since), "dd MMM")}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-xs text-muted-foreground">Not known</span>
                            )}
                          </td>
                          <td className="hidden px-4 py-2.5 text-xs sm:table-cell">{o.holder}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            {canAssign && !ASSIGNABLE.includes(o.stage) ? (
                              <span className="text-xs text-muted-foreground">After printing</span>
                            ) : canAssign ? (
                              <Button
                                size="sm"
                                variant={o.open_jobs ? "ghost" : "outline"}
                                className="h-8 rounded-lg"
                                aria-label={`Assign a team to ${o.order_no}`}
                                onClick={() => setAssign({ orderNo: o.order_no })}
                              >
                                <UserPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                                {o.open_jobs ? "Add team" : "Assign team"}
                              </Button>
                            ) : (
                              !o.open_jobs && <span className="text-xs text-muted-foreground">No team yet</span>
                            )}
                            {o.open_jobs > 0 && (
                              <span className="block text-[11px] text-muted-foreground">
                                {o.open_jobs} job{o.open_jobs === 1 ? "" : "s"} booked
                              </span>
                            )}
                          </td>
                        </LinkRow>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollTable>
            )}
          </div>
        </>
      )}
      <JobDialog
        open={!!assign}
        defaultOrderNo={assign?.orderNo}
        onClose={() => setAssign(null)}
      />
    </>
  );
}
