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

const TH = "px-3 py-2 font-medium text-muted-foreground";

/**
 * Stages where every store still to install is printed, so a team can be booked (owner,
 * 2026-12-12: no field job before production is done). An order sits at its least advanced
 * store, so from Ready on, all of its open stores are printed.
 */
const ASSIGNABLE: TrackerStage[] = ["READY", "OUT_FOR_INSTALL", "AWAITING_CSM"];

/**
 * The Production Manager's way into Work Allocation from his home page (owner, 2026-12-12):
 * book one team, plan a day of several orders, or open the board and grid. A row of buttons beside
 * the title, so the orders themselves start higher on the page (owner, 2026-12-25).
 */
function AllocationShortcuts({ onAssign }: { onAssign: () => void }) {
  return (
    <>
      <Button size="sm" className="h-9 rounded-lg" title="Book a team for one order" onClick={onAssign}>
        <UserPlus className="mr-1.5 h-4 w-4" aria-hidden /> Assign work
      </Button>
      <Button asChild size="sm" variant="outline" className="h-9 rounded-lg">
        <Link to="/admin/route-plan" title="Route plan: several orders, one team">
          <RouteIcon className="mr-1.5 h-4 w-4 text-violet-600 dark:text-violet-300" aria-hidden /> Bulk assign
        </Link>
      </Button>
      <Button asChild size="sm" variant="outline" className="h-9 rounded-lg">
        <Link to="/admin/board" title="Who works where today">
          <ClipboardList className="mr-1.5 h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden /> Daily board
        </Link>
      </Button>
      <Button asChild size="sm" variant="outline" className="h-9 rounded-lg">
        <Link to="/admin/grid" title="The team's week at a glance">
          <CalendarDays className="mr-1.5 h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> Weekly grid
        </Link>
      </Button>
    </>
  );
}

/** Printed, not on hold, and no field team booked yet. */
const needsTeam = (o: TrackerOrder) => o.stage === "READY" && o.open_jobs === 0 && !o.on_hold;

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
  const [teamless, setTeamless] = useState(false);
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
        (!teamless || needsTeam(o)) &&
        (!needle ||
          o.order_no.toLowerCase().includes(needle) ||
          o.client_name.toLowerCase().includes(needle) ||
          short(o.client_name).toLowerCase().includes(needle) ||
          (o.csm.name ?? "").toLowerCase().includes(needle)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- short changes only as names load
  }, [data, stage, teamless, q]);
  const cols = useColumnFilters(searched, {
    order: (o) => o.order_no,
    client: (o) => short(o.client_name),
    csm: (o) => o.csm.name ?? "",
    stage: (o) => [o.stage_label, ...(o.on_hold ? ["On hold"] : [])],
    stores: (o) => `${o.stores_installed} of ${o.stores_total} installed`,
    locations: (o) => o.locations || "",
    days: { number: (o) => o.days, unit: "days" },
    holder: (o) => o.holder,
    team: (o) => (o.open_jobs > 0 ? `${o.open_jobs} booked` : canAssign && !ASSIGNABLE.includes(o.stage) ? "After printing" : "No team yet"),
  });
  const shown = cols.filtered;

  const teamlessCount = (data?.orders ?? []).filter(needsTeam).length;

  const stageLabel = (key: TrackerStage) => data?.stages.find((s) => s.key === key)?.label ?? key;

  return (
    <>
      <PageHeader
        title="Production Tracker"
        description="Where each active order stands, for how long, and who it waits on."
        crumbs={crumbs}
        className="mb-4"
        actions={canAssign && <AllocationShortcuts onAssign={() => setAssign({})} />}
      />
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
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-5">
            {data.stages.map((s) => {
              const look = STAGE_LOOK[s.key];
              const Icon = look.icon;
              const active = stage === s.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={active}
                  title={active ? "Showing these. Click to clear" : "Show these orders"}
                  onClick={() => {
                    setTeamless(false);
                    setStage(active ? null : s.key);
                  }}
                  className={cn(
                    "flex min-h-14 items-center gap-2.5 rounded-xl border bg-card px-3 py-2 text-left shadow-soft transition-[border-color,box-shadow] hover:border-primary/40 hover:shadow-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    active && "border-primary ring-2 ring-primary/40",
                  )}
                >
                  <span className={cn("shrink-0 rounded-lg border p-1.5", look.tone)}>
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="text-xl font-bold tabular-nums tracking-tight">{data.counts[s.key] ?? 0}</span>
                  <span className="min-w-0 text-xs font-medium leading-tight text-muted-foreground">{s.label}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Search the tracker"
                placeholder="Order no, client or CSM"
                className="h-9 pl-9"
              />
            </div>
            {canAssign && (teamlessCount > 0 || teamless) && (
              <Button
                size="sm"
                variant={teamless ? "default" : "outline"}
                aria-pressed={teamless}
                className="h-9 rounded-lg"
                title="Printed orders with no field team booked yet"
                onClick={() => {
                  setStage(null);
                  setTeamless((v) => !v);
                }}
              >
                <PackageCheck className="mr-1.5 h-4 w-4" aria-hidden /> Ready, no team yet ({teamlessCount})
              </Button>
            )}
            <ClearColumnFilters active={cols.active} onClear={cols.clear} />
            {stage && <FilterChip label={stageLabel(stage)} onClear={() => setStage(null)} />}
            <p className="text-xs text-muted-foreground sm:ml-auto">
              Days in stage: amber after {STAGE_AGING.warn}, red after {STAGE_AGING.severe}.
            </p>
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border bg-card">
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
                          <td className="whitespace-nowrap px-3 py-2">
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
                          <td className="px-3 py-2 text-xs">
                            <ClientName name={o.client_name} />
                            <span className="block text-[11px] text-muted-foreground">CSM: {o.csm.name ?? "Not set"}</span>
                          </td>
                          <td className="px-3 py-2">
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
                          <td className="hidden whitespace-nowrap px-3 py-2 text-xs tabular-nums sm:table-cell">
                            {o.stores_installed} of {o.stores_total} installed
                          </td>
                          <td className="hidden max-w-[14rem] px-3 py-2 text-xs text-muted-foreground sm:table-cell">
                            {o.locations || "Not set"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right">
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
                          <td className="hidden px-3 py-2 text-xs sm:table-cell">{o.holder}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-right">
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
