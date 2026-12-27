import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2, MapPin, Plus, Route as RouteIcon, X } from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import { cn } from "@/lib/utils";
import { fetchRouteSuggestions, type RouteSuggestion } from "@/api/routePlan";
import type { WorkJob } from "@/api/allocation";

/**
 * The stores a stop covers: the printed ones still to install when only some are printed,
 * otherwise none, which means the whole order (as a single job starts).
 */
export const stopStoreIds = (s: RouteSuggestion) => {
  const open = s.stores.filter((x) => !x.installed);
  const printed = open.filter((x) => x.ready !== false).map((x) => x.id);
  return printed.length && printed.length < open.length ? printed : [];
};

/**
 * "Add a stop on this trip" (owner, 2026-12-20): in place of the old "second CSM code". One team
 * often does work for two CSMs on the same trip, so the form offers other open orders in the
 * same area (then the same district), any CSM's. A stop added here becomes its own job on a
 * Route Plan: its CSM is that order's CSM, who sees it and is told, and the grid shows both.
 */
export function TripStopsPicker({
  orderId,
  orderNo,
  stops,
  onChange,
  oneDay,
}: {
  orderId: number;
  orderNo: string;
  stops: RouteSuggestion[];
  onChange: (stops: RouteSuggestion[]) => void;
  /** A trip is one day; a job over several days cannot take stops. */
  oneDay: boolean;
}) {
  const [open, setOpen] = useState(stops.length > 0);
  const [all, setAll] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: ["work-jobs", "route-suggestions", orderId],
    queryFn: () => fetchRouteSuggestions(orderId),
    enabled: open && oneDay,
    staleTime: 60_000,
  });
  const taken = new Set(stops.map((s) => s.id));
  const offers = (data?.orders ?? []).filter((o) => !taken.has(o.id));
  const shown = all ? offers : offers.slice(0, 5);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-10 items-center gap-2 justify-self-start rounded-xl border border-dashed px-3 text-sm font-medium text-primary hover:bg-primary/5"
      >
        <Plus className="h-4 w-4" aria-hidden /> Add a stop on this trip
        <span className="hidden font-normal text-muted-foreground sm:inline">
          (another order, any CSM)
        </span>
      </button>
    );
  }

  return (
    <div className="grid gap-3 rounded-xl border bg-muted/20 p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <RouteIcon className="h-4 w-4 text-primary" aria-hidden /> Stops on this trip
          </p>
          <p className="text-xs text-muted-foreground">
            The same team, the same day. Each stop is its own job: its CSM sees it and is told.
          </p>
        </div>
        {stops.length === 0 && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Close the trip stops"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <ol className="grid gap-1.5 text-sm">
        <li className="flex items-center gap-2 rounded-lg bg-background px-2.5 py-2">
          <Seq n={1} />
          <span className="font-mono text-xs font-semibold text-primary">{orderNo}</span>
          <span className="text-xs text-muted-foreground">this job</span>
        </li>
        {stops.map((s, i) => (
          <li key={s.id} className="flex items-center gap-2 rounded-lg bg-background px-2.5 py-2">
            <Seq n={i + 2} />
            <StopText s={s} />
            <button
              type="button"
              onClick={() => onChange(stops.filter((x) => x.id !== s.id))}
              className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
              aria-label={`Take ${s.order_no} off the trip`}
            >
              <X className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ol>

      {!oneDay ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          A trip is one day. Set the end date to the start date to add stops.
        </p>
      ) : isLoading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Finding orders nearby…
        </p>
      ) : isError ? (
        <p className="text-xs text-destructive">Could not load the nearby orders.</p>
      ) : !data?.area ? (
        <p className="text-xs text-muted-foreground">
          This order&rsquo;s stores are not at a listed area, so nothing nearby can be suggested.
          Use{" "}
          <Link to="/admin/route-plan" className="font-medium text-primary hover:underline">
            Route Plan
          </Link>{" "}
          to pick any orders.
        </p>
      ) : offers.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No other open order near {data.area}
          {data.district ? ` or in ${data.district}` : ""}.
        </p>
      ) : (
        <div className="grid gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            Open orders near {data.area}
            {data.district ? ` · ${data.district}` : ""}
          </p>
          <ul className="grid gap-1.5">
            {shown.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  disabled={stops.length >= 14}
                  onClick={() => onChange([...stops, s])}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-left text-sm hover:border-primary/50 hover:bg-primary/5 disabled:opacity-50"
                >
                  <Plus className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <StopText s={s} />
                  <span
                    className={cn(
                      "ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      s.match === "area"
                        ? "bg-blue-500/10 text-blue-700 dark:text-blue-300"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {s.match === "area" ? "Same area" : "Same district"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {offers.length > shown.length && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="justify-self-start text-xs font-medium text-primary hover:underline"
            >
              Show {offers.length - shown.length} more
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * An existing job that is a stop on a trip: the whole trip in visit order, read from the day's
 * jobs. Changing the trip itself is done stop by stop, or on the Route Plan page.
 */
export function TripStopsView({ job, sameDay }: { job: WorkJob; sameDay: WorkJob[] }) {
  if (!job.route_plan_id) return null;
  const stops = sameDay
    .filter((j) => j.route_plan_id === job.route_plan_id && j.status !== "CANCELLED")
    .sort((a, b) => (a.route_seq ?? 0) - (b.route_seq ?? 0));
  if (stops.length < 2) return null;
  return (
    <div className="grid gap-2 rounded-xl border bg-muted/20 p-3">
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <RouteIcon className="h-4 w-4 text-primary" aria-hidden /> Stop {job.route_seq} of{" "}
        {stops.length} on this trip
      </p>
      <ol className="grid gap-1.5 text-sm">
        {stops.map((j) => (
          <li
            key={j.id}
            className={cn(
              "flex items-center gap-2 rounded-lg bg-background px-2.5 py-2",
              j.id === job.id && "ring-1 ring-primary/40",
            )}
          >
            <Seq n={j.route_seq ?? 0} />
            <span className="font-mono text-xs font-semibold text-primary">
              {j.order?.order_no ?? j.custom_name ?? "No order"}
            </span>
            {j.order && (
              <span className="min-w-0 truncate text-xs">
                <ClientName name={j.order.client_name} />
              </span>
            )}
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {j.id === job.id ? "this job" : (j.csm?.name ?? "No CSM")}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Seq({ n }: { n: number }) {
  return (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground">
      {n}
    </span>
  );
}

function StopText({ s }: { s: RouteSuggestion }) {
  const where = s.stores.find((x) => x.location)?.location;
  return (
    <span className="min-w-0">
      <span className="flex items-center gap-1.5">
        <span className="font-mono text-xs font-semibold text-primary">{s.order_no}</span>
        <span className="min-w-0 truncate text-xs">
          <ClientName name={s.client_name} />
        </span>
      </span>
      <span className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
        {where && (
          <>
            <MapPin className="h-3 w-3 shrink-0" aria-hidden /> {where} ·{" "}
          </>
        )}
        {s.csm_name ?? "No CSM"}
        {!s.ready && " · still printing"}
      </span>
    </span>
  );
}
