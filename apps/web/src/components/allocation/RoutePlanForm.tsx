import { NameText } from "@/components/common/NameText";
import { ClientName } from "@/components/common/ClientName";
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Loader2, MapPin, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  PLACE_LABELS,
  addDays,
  fetchLeave,
  fetchWorkJobs,
  formatJobDates,
  firstStores,
  printingBlock,
  todayIST,
  type Area,
  type AreaLocality,
  type FieldRole,
  type SubVendor,
  type JobConflict,
  type JobStore,
  type LeaveClash,
  type OrderOption,
} from "@/api/allocation";
import {
  createRoutePlan,
  fetchRouteSuggestions,
  type RoutePlanInput,
  type RouteSuggestion,
} from "@/api/routePlan";
import { AreaNamePicker, OrderPicker, StoreTag } from "./JobDialog";
import { TeamPicker, teamShortfall } from "./TeamPicker";
import { areasQuery, csmOptionsQuery, fieldStaffQuery, usePrefetchJobLookups } from "./jobLookups";

/** The API takes two to fifteen stops. */
const MAX_STOPS = 15;

interface Stop {
  /** Stays with the stop while it moves up and down, so React keeps its inputs. */
  key: number;
  /** `ready` false: not every store still to install is printed, so the stops must be ticked. */
  order: { id: number; order_no: string; client_name: string; stores: JobStore[]; ready?: boolean };
  store_ids: number[];
  locality: AreaLocality | null;
  area_name: string;
  /** The area was read from the store locations, so changing the stores reads it again. */
  area_auto: boolean;
  /** Null lets the API use the CSM who raised the order. */
  csm_user_id: number | null;
  work_details: string;
}

let stopKey = 0;

const NO_ROLES: Record<FieldRole, boolean> = { PASTER: false, HELPER: false, DRIVER: false };
const NO_BLANKS: Record<FieldRole, number> = { PASTER: 0, HELPER: 0, DRIVER: 0 };

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/**
 * The listed area named by one of the stop's store locations: the chosen stores first, else any
 * store on the order. This is the same rule the API uses when no area is sent.
 */
function areaOf(stores: JobStore[], storeIds: number[], areas: Area[]): Area | null {
  const byName = new Map(areas.filter((a) => a.is_active).map((a) => [norm(a.name), a]));
  const picked = storeIds.length ? stores.filter((s) => storeIds.includes(s.id)) : stores;
  for (const s of picked) {
    const found = byName.get(norm(s.location));
    if (found) return found;
  }
  return null;
}

/** Fills the stop's Base City / Out of Base City and area from its stores, unless someone picked them by hand. */
function withAutoArea(stop: Stop, areas: Area[]): Stop {
  if (!stop.area_auto) return stop;
  const area = areaOf(stop.order.stores, stop.store_ids, areas);
  return { ...stop, locality: area?.locality ?? null, area_name: area?.name ?? "" };
}

/**
 * Route Plan (D19): one date, one team, several orders in the order they are visited. Picking
 * the first order lists other open orders in the same area, then the same district, so an Out of Base City
 * trip can take in everything nearby. Each stop is saved as its own job; the first one holds
 * the team's day.
 */
export function RoutePlanForm() {
  const qc = useQueryClient();
  usePrefetchJobLookups();
  const tomorrow = addDays(todayIST(), 1);

  const [date, setDate] = useState(tomorrow);
  const [slots, setSlots] = useState<Record<number, FieldRole>>({});
  const [memberIds, setMemberIds] = useState<number[]>([]);
  const [vendor, setVendor] = useState<SubVendor | null>(null);
  const [required, setRequired] = useState<Record<FieldRole, boolean>>(NO_ROLES);
  const [blanks, setBlanksState] = useState<Record<FieldRole, number>>(NO_BLANKS);
  const [stops, setStops] = useState<Stop[]>([]);
  const [conflicts, setConflicts] = useState<JobConflict[]>([]);
  const [leaveConflicts, setLeaveConflicts] = useState<LeaveClash[]>([]);

  const { data: areaData } = useQuery(areasQuery);
  const { data: csmData } = useQuery(csmOptionsQuery);
  const { data: staffData } = useQuery(fieldStaffQuery);
  const areas = useMemo(() => areaData?.areas ?? [], [areaData]);
  const csms = csmData?.csms ?? [];

  // Stops added before the area list arrived get their area once it does.
  useEffect(() => {
    if (areas.length) setStops((list) => list.map((s) => (s.area_name ? s : withAutoArea(s, areas))));
  }, [areas]);

  // Who is already booked that day, and who is on leave, to mark them in the team picker.
  const { data: dayJobs, isPending: jobsPending } = useQuery({
    queryKey: ["work-jobs", "list", { from: date, to: date }],
    queryFn: () => fetchWorkJobs({ from: date, to: date }),
    enabled: !!date,
  });
  const { data: leaveData, isPending: leavePending } = useQuery({
    queryKey: ["leave", "list", { from: date, to: date, status: "APPROVED" }],
    queryFn: () => fetchLeave({ from: date, to: date, status: "APPROVED" }),
    enabled: !!date,
  });
  const checking = !!date && (jobsPending || leavePending);
  const busy = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const j of dayJobs?.jobs ?? []) {
      if (j.status === "CANCELLED") continue;
      for (const m of j.members)
        map.set(m.user_id, [
          ...(map.get(m.user_id) ?? []),
          `${j.order?.order_no ?? "a job with no order"} (${formatJobDates(j.start_date, j.end_date)})`,
        ]);
    }
    return map;
  }, [dayJobs]);
  const onLeave = useMemo(() => {
    const map = new Map<number, string>();
    for (const l of leaveData?.leave ?? []) map.set(l.user.id, formatJobDates(l.from_date, l.to_date));
    return map;
  }, [leaveData]);

  const staff = (staffData?.staff ?? []).filter((s) => s.is_active || memberIds.includes(s.id)).map(s => ({...s, role: slots[s.id] ?? s.role}));
  const chosen = staff.filter((s) => memberIds.includes(s.id));
  const roleCount = (r: FieldRole) => chosen.filter((s) => s.role === r).length;
  const requiredOf = (r: FieldRole) => required[r] || roleCount(r) > 0;
  const clashing = chosen.filter((s) => busy.has(s.id));
  const chosenOnLeave = chosen.filter((s) => onLeave.has(s.id));
  const roleOf = (id: number) => staff.find((s) => s.id === id)?.role;

  const clearClashes = () => {
    setConflicts([]);
    setLeaveConflicts([]);
  };

  /** A role that had people stays Required when its last person is taken off, as on the job form. */
  const setTeam = (ids: number[]) => {
    const had = (r: FieldRole) => memberIds.some((id) => roleOf(id) === r);
    setRequired((req) => ({
      PASTER: req.PASTER || had("PASTER"),
      HELPER: req.HELPER || had("HELPER"),
      DRIVER: req.DRIVER || had("DRIVER"),
    }));
    setMemberIds(ids);
    clearClashes();
  };

  /** Saying a role is not required takes its people off the team. */
  const setRoleRequired = (role: FieldRole, on: boolean) => {
    if (!on) {
      setMemberIds((ids) => ids.filter((id) => roleOf(id) !== role));
      clearClashes();
    }
    setRequired((req) => ({ ...req, [role]: on }));
    setBlanksState((b) => ({ ...b, [role]: 0 }));
  };

  const setBlanks = (role: FieldRole, n: number) =>
    setBlanksState((b) => ({ ...b, [role]: Math.max(0, n) }));

  // --- Stops ---------------------------------------------------------------

  const onPlan = new Set(stops.map((s) => s.order.id));
  const full = stops.length >= MAX_STOPS;

  const addStop = (order: Stop["order"], storeIds: number[], csmUserId: number | null) => {
    if (onPlan.has(order.id)) {
      toast.info(`${order.order_no} is already on the plan.`);
      return;
    }
    if (full) {
      toast.info(`A route plan can have at most ${MAX_STOPS} stops.`);
      return;
    }
    const stop = withAutoArea(
      {
        key: ++stopKey,
        order,
        store_ids: storeIds,
        locality: null,
        area_name: "",
        area_auto: true,
        csm_user_id: csmUserId,
        work_details: "",
      },
      areas,
    );
    setStops((list) => [...list, stop]);
    clearClashes();
  };

  /** From the order search: one store is picked for you; the CSM is the order's creator. */
  const addOrder = (o: OrderOption | null) => {
    if (!o) return;
    const csm = csms.some((c) => c.id === o.created_by) ? o.created_by : null;
    addStop(o, firstStores(o), csm);
  };

  const updateStop = (key: number, change: (s: Stop) => Stop) =>
    setStops((list) => list.map((s) => (s.key === key ? change(s) : s)));

  const moveStop = (index: number, by: -1 | 1) =>
    setStops((list) => {
      const to = index + by;
      if (to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });

  const removeStop = (key: number) => {
    setStops((list) => list.filter((s) => s.key !== key));
    clearClashes();
  };

  // --- Nearby open orders --------------------------------------------------

  const firstId = stops[0]?.order.id;
  const laterIds = stops
    .slice(1)
    .map((s) => s.order.id)
    .sort((a, b) => a - b);
  const {
    data: nearby,
    isFetching: nearbyLoading,
    isPlaceholderData: nearbyOld,
    error: nearbyError,
  } = useQuery({
    queryKey: ["work-jobs", "route-suggestions", firstId, laterIds],
    queryFn: () => fetchRouteSuggestions(firstId!, laterIds),
    enabled: !!firstId,
    // Adding a stop keeps the list on screen while it refreshes, instead of blinking empty.
    placeholderData: keepPreviousData,
  });
  const suggestions = firstId ? (nearby?.orders ?? []).filter((o) => !onPlan.has(o.id)) : [];

  /**
   * A suggested order with stores in several places starts with only the nearby stores picked,
   * the ones in the first stop's area or district. An order with one store picks that store.
   */
  const addSuggestion = (o: RouteSuggestion) => {
    const district = norm(nearby?.district);
    const near = new Set(
      areas
        .filter((a) => a.is_active && (norm(a.name) === norm(nearby?.area) || (!!district && norm(a.district) === district)))
        .map((a) => norm(a.name)),
    );
    const nearStores = o.stores.filter((s) => near.has(norm(s.location))).map((s) => s.id);
    // A suggestion lists only printed stores (owner, 2026-12-12). When some other store of the
    // order is still printing, the whole order cannot go, so the stores are named.
    const storeIds =
      nearStores.length > 0 && nearStores.length < o.stores.length
        ? nearStores
        : o.stores.length === 1 || !o.ready
          ? o.stores.map((s) => s.id)
          : [];
    // The suggestion names the order's CSM; null lets the API take the order's creator.
    const csm = csms.find((c) => c.name === o.csm_name)?.id ?? null;
    addStop({ id: o.id, order_no: o.order_no, client_name: o.client_name, stores: o.stores, ready: o.ready }, storeIds, csm);
  };

  // --- Save ----------------------------------------------------------------

  const reset = () => {
    setDate(addDays(todayIST(), 1));
    setMemberIds([]);
    setVendor(null);
    setRequired(NO_ROLES);
    setBlanksState(NO_BLANKS);
    setStops([]);
    clearClashes();
  };

  const save = useMutation({
    mutationFn: (bookAnyway?: boolean) => {
      const body: RoutePlanInput = {
        date,
        member_ids: memberIds,
        member_roles: slots,
        sub_vendor_name: vendor?.name.trim() || null,
        sub_vendor_phone: vendor?.phone.trim() || null,
        // Picking someone already booked is the go-ahead to book both, as on the job form.
        allow_double_booking: bookAnyway ?? clashing.length > 0,
        stops: stops.map((s) => ({
          order_id: s.order.id,
          store_ids: s.store_ids,
          area_name: s.area_name || null,
          locality: s.locality,
          work_details: s.work_details.trim() || null,
          csm_user_id: s.csm_user_id,
        })),
      };
      return createRoutePlan(body);
    },
    onSuccess: (saved) => {
      const n = saved.jobs.length;
      toast.success(`Route plan saved: ${n} ${n === 1 ? "stop" : "stops"} on ${formatJobDates(date, date)}. The team has been told.`);
      qc.invalidateQueries({ queryKey: ["work-jobs"] });
      // The tracker and its "Ready, no team yet" list count the order's open jobs.
      qc.invalidateQueries({ queryKey: ["production-tracker"] });
      reset();
    },
    onError: (err: unknown) => {
      const data = (err as { response?: { data?: { conflicts?: unknown; leave_conflicts?: unknown } } })?.response?.data;
      setConflicts(Array.isArray(data?.conflicts) ? (data.conflicts as JobConflict[]) : []);
      setLeaveConflicts(Array.isArray(data?.leave_conflicts) ? (data.leave_conflicts as LeaveClash[]) : []);
      toast.error(friendlyError(err, "Could not save the route plan."));
    },
  });

  // Stops still printing: a warning only, the team may go now (owner, 2026-12-20).
  const printingStops = stops.flatMap((s, i) => (printingBlock(s.order, s.store_ids) ? [i + 1] : []));

  // What is still missing, said next to the save button rather than left to guess.
  const missing = (() => {
    if (!date) return "Pick the date.";
    if (memberIds.length === 0 && !vendor) return "Pick the team.";
    const short = teamShortfall(roleCount, requiredOf, vendor);
    if (short) return short;
    if (stops.length < 2) return stops.length ? "Add at least one more order." : "Add at least two orders.";
    const noArea = stops.findIndex((s) => !s.locality || !s.area_name);
    if (noArea >= 0) return `Stop ${noArea + 1}: choose Base City or Out of Base City and the area.`;
    if (chosenOnLeave.length) return "Someone on the team is on leave that day.";
    if (checking) return "Checking who is free on this day…";
    return null;
  })();

  const activeAreas = areas.filter((a) => a.is_active);
  const areaNames = (locality: AreaLocality) =>
    activeAreas
      .filter((a) => a.locality === locality)
      .map((a) => a.name)
      .sort((a, b) => a.localeCompare(b));

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="grid min-w-0 content-start gap-4">
        {/* Day and team */}
        <section className="surface-panel grid gap-4 p-3 sm:p-4">
          <div className="grid gap-1">
            <h2 className="text-base font-semibold">Day and team</h2>
            <p className="text-sm text-muted-foreground">The same team goes to every stop on this day.</p>
          </div>
          <div className="grid gap-2 sm:max-w-xs">
            <Label htmlFor="route-date">Date</Label>
            <Input
              id="route-date"
              type="date"
              value={date}
              min={todayIST()}
              onChange={(e) => {
                setDate(e.target.value);
                clearClashes();
              }}
            />
            {date && (
              <p className="text-xs text-muted-foreground">
                {date === tomorrow ? "Tomorrow · " : date === todayIST() ? "Today · " : ""}
                {new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  timeZone: "UTC",
                })}
              </p>
            )}
          </div>
          <TeamPicker
            staff={staff}
            selected={memberIds}
            required={{ PASTER: requiredOf("PASTER"), HELPER: requiredOf("HELPER"), DRIVER: requiredOf("DRIVER") }}
            blanks={blanks}
            busy={busy}
            onLeave={onLeave}
            checking={checking}
            onChange={setTeam}
            onPickRole={(id, role) => setSlots(old => ({...old, [id]: role}))}
            onRequired={setRoleRequired}
            onBlanks={setBlanks}
            vendor={vendor}
            onVendor={setVendor}
          />
          {chosenOnLeave.length > 0 && (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {chosenOnLeave.map((s) => s.name).join(", ")} {chosenOnLeave.length === 1 ? "is" : "are"} on leave that
              day. Pick someone else or change the date.
            </p>
          )}
          {clashing.length > 0 && (
            <p className="flex items-start gap-1.5 text-xs text-amber-600">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {clashing.map((s) => s.name).join(", ")} already {clashing.length === 1 ? "has" : "have"} work that day.
              Saving books them on this plan as well.
            </p>
          )}
        </section>

        {/* Stops */}
        <section className="surface-panel grid gap-4 p-3 sm:p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="grid gap-1">
              <h2 className="text-base font-semibold">Stops</h2>
              <p className="text-sm text-muted-foreground">In the order the team visits them. Use the arrows to change it.</p>
            </div>
            <span className="text-sm text-muted-foreground">
              {stops.length} of {MAX_STOPS}
            </span>
          </div>

          {stops.length > 0 && (
            <ol className="grid gap-3">
              {stops.map((s, i) => (
                <StopCard
                  key={s.key}
                  stop={s}
                  index={i}
                  last={i === stops.length - 1}
                  areaNames={areaNames}
                  csms={csms}
                  onMove={(by) => moveStop(i, by)}
                  onRemove={() => removeStop(s.key)}
                  onChange={(change) => updateStop(s.key, change)}
                  areas={areas}
                />
              ))}
            </ol>
          )}

          {full ? (
            <p className="text-sm text-muted-foreground">This plan has the most stops it can take.</p>
          ) : (
            <div className="grid gap-2">
              <Label>{stops.length ? "Add another order" : "First order"}</Label>
              <OrderPicker value={null} onChange={addOrder} />
            </div>
          )}
        </section>
      </div>

      {/* Nearby open orders */}
      <aside className="surface-panel grid min-w-0 content-start gap-3 p-3 sm:p-4 lg:sticky lg:top-4 lg:row-span-2 lg:self-start">
        <div className="grid gap-1">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <MapPin className="h-4 w-4 text-primary" /> Nearby open orders
          </h2>
          <p className="text-sm text-muted-foreground">
            {!firstId
              ? "Pick the first order. Other open orders near it show here."
              : nearby?.area
                ? `Same area (${nearby.area}) first, then the rest of ${nearby.district ?? "its district"}. Ready means production is done.`
                : "Orders in the same area as the first stop, then the same district."}
          </p>
        </div>
        {firstId &&
          (nearbyError ? (
            <p className="text-sm text-destructive">{friendlyError(nearbyError, "Could not load nearby orders.")}</p>
          ) : !nearby && nearbyLoading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Looking for orders nearby…
            </p>
          ) : nearby && !nearby.area ? (
            <p className="text-sm text-muted-foreground">
              The first order's stores are not at a listed area, so there is nothing to suggest.
            </p>
          ) : suggestions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No other open orders nearby.</p>
          ) : (
            <ul className={cn("grid gap-2", nearbyOld && "opacity-60")}>
              {suggestions.map((o) => (
                <li key={o.id} className="grid gap-2 rounded-xl border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm">
                        <span className="font-mono font-semibold">{o.order_no}</span> · <ClientName name={o.client_name} />
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {[o.csm_name, `${o.stores.length} ${o.stores.length === 1 ? "store" : "stores"} to do`]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0 rounded-xl"
                      disabled={full}
                      onClick={() => addSuggestion(o)}
                      aria-label={`Add ${o.order_no} to the plan`}
                    >
                      <Plus className="mr-1 h-4 w-4" /> Add
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5",
                        o.match === "area" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                      )}
                    >
                      {o.match === "area" ? "Same area" : "Same district"}
                    </span>
                    {o.ready && <span className="rounded-full bg-success/15 px-2 py-0.5 text-success">Ready</span>}
                    <span className="min-w-0 truncate text-muted-foreground">
                      {[...new Set(o.stores.map((s) => s.location).filter(Boolean))].join(", ")}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ))}
      </aside>

      {/* Clashes and save */}
      <div className="grid min-w-0 gap-3 lg:col-start-1">
        {leaveConflicts.length > 0 && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <div className="mb-2 flex items-center gap-2 font-medium text-destructive">
              <AlertTriangle className="h-4 w-4" /> On leave
            </div>
            <ul className="grid gap-1">
              {leaveConflicts.map((l) => (
                <li key={l.leave_id}>
                  <span className="font-medium">{l.name}</span> is on leave {formatJobDates(l.from_date, l.to_date)}
                  {l.reason ? ` (${l.reason})` : ""}. Take them off the team or change the date.
                </li>
              ))}
            </ul>
          </div>
        )}
        {conflicts.length > 0 && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <div className="mb-2 flex items-center gap-2 font-medium text-destructive">
              <AlertTriangle className="h-4 w-4" /> Already booked
            </div>
            <ul className="mb-3 grid gap-1">
              {conflicts.map((c) => (
                <li key={`${c.user_id}-${c.job_id}`}>
                  <span className="font-medium">{c.name}</span> is on {c.order_no ?? "a job with no order"} (
                  {formatJobDates(c.start_date, c.end_date)}){c.work_details ? ` — ${c.work_details}` : ""}
                </li>
              ))}
            </ul>
            <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>
              Book anyway
            </Button>
          </div>
        )}
        <div className="surface-panel sticky bottom-2 z-10 flex flex-wrap items-center gap-2 p-3">
          <p className="mr-auto min-w-0 text-sm text-muted-foreground" aria-live="polite">
            {missing ?? `${stops.length} stops ready to save.`}
            {!missing && printingStops.length > 0 && (
              <span className="block text-xs text-orange-700 dark:text-orange-300">
                Still printing at stop {printingStops.join(", ")}. Installation waits for printing.
              </span>
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending || (stops.length === 0 && memberIds.length === 0 && !vendor)}
            onClick={reset}
          >
            Start over
          </Button>
          <Button type="button" onClick={() => save.mutate(undefined)} disabled={!!missing || save.isPending}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save route plan
          </Button>
        </div>
      </div>
    </div>
  );
}

/** One stop: its order, which stores, where, the CSM and the work to do. */
function StopCard({
  stop,
  index,
  last,
  areas,
  areaNames,
  csms,
  onMove,
  onRemove,
  onChange,
}: {
  stop: Stop;
  index: number;
  last: boolean;
  areas: Area[];
  areaNames: (locality: AreaLocality) => string[];
  csms: { id: number; name: string }[];
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onChange: (change: (s: Stop) => Stop) => void;
}) {
  const { order } = stop;

  const toggleStore = (id: number, on: boolean) =>
    onChange((s) =>
      withAutoArea({ ...s, store_ids: on ? [...s.store_ids, id] : s.store_ids.filter((x) => x !== id) }, areas),
    );

  /**
   * Pressing the chosen Base City / Out of Base City again clears it. Switching keeps the area only if it is listed
   * under the new choice.
   */
  const pickLocality = (l: AreaLocality) =>
    onChange((s) =>
      s.locality === l
        ? { ...s, locality: null, area_name: "", area_auto: false }
        : {
            ...s,
            locality: l,
            area_name: areaNames(l).some((n) => norm(n) === norm(s.area_name)) ? s.area_name : "",
            area_auto: false,
          },
    );

  return (
    <li className="grid gap-3 rounded-xl border bg-background p-3 sm:p-4">
      <div className="flex items-start gap-2">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
          aria-label={`Stop ${index + 1}`}
        >
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">
            <span className="font-mono font-semibold">{order.order_no}</span> · <ClientName name={order.client_name} />
          </div>
          {index === 0 && <div className="text-xs text-muted-foreground">First stop. Holds the team's day.</div>}
        </div>
        <div className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9"
            aria-label={`Move stop ${index + 1} up`}
            disabled={index === 0}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9"
            aria-label={`Move stop ${index + 1} down`}
            disabled={last}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9 text-destructive hover:text-destructive"
            aria-label={`Remove ${order.order_no} from the plan`}
            onClick={onRemove}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {order.stores.length > 0 && (
        <div className="grid gap-2">
          <Label>
            Stores to visit{" "}
            <span className="font-normal text-muted-foreground">(optional, none means the whole order)</span>
          </Label>
          <div className="grid max-h-40 gap-1 overflow-y-auto rounded-xl border p-2 sm:grid-cols-2">
            {order.stores.map((s) => (
              <label
                key={s.id}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/50",
                  s.ready === false && !stop.store_ids.includes(s.id) && "cursor-not-allowed opacity-60",
                )}
              >
                <Checkbox
                  className="mt-0.5"
                  disabled={s.ready === false && !stop.store_ids.includes(s.id)}
                  checked={stop.store_ids.includes(s.id)}
                  onCheckedChange={(c) => toggleStore(s.id, !!c)}
                />
                <span className="min-w-0">
                  <span className="font-medium">
                    {s.s_no}. {s.store_name}
                  </span>
                  <StoreTag store={s} />
                  {s.location && <span className="block truncate text-xs text-muted-foreground"><NameText>{s.location}</NameText></span>}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>Where</Label>
            <div
              role="radiogroup"
              aria-label={`Base City or Out of Base City for stop ${index + 1}`}
              className="inline-flex rounded-xl border bg-muted/40 p-1 text-sm"
            >
              {(["LOCAL", "NON_LOCAL"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={stop.locality === l}
                  onClick={() => pickLocality(l)}
                  className={cn(
                    "min-h-8 rounded-lg px-3 font-medium transition-colors",
                    stop.locality === l
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {PLACE_LABELS[l]}
                </button>
              ))}
            </div>
          </div>
          {stop.locality ? (
            <AreaNamePicker
              names={areaNames(stop.locality)}
              value={stop.area_name}
              onChange={(name) => onChange((s) => ({ ...s, area_name: name, area_auto: false }))}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              No store location matches a listed area. Choose Base City or Out of Base City, then the area.
            </p>
          )}
        </div>
        <div className="grid content-start gap-2">
          <Label>CSM</Label>
          <Select
            value={stop.csm_user_id ? String(stop.csm_user_id) : undefined}
            onValueChange={(v) => onChange((s) => ({ ...s, csm_user_id: Number(v) }))}
          >
            <SelectTrigger aria-label={`CSM for stop ${index + 1}`}>
              <SelectValue placeholder="The order's CSM" />
            </SelectTrigger>
            <SelectContent>
              {csms.map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid gap-2">
        <Label htmlFor={`stop-work-${stop.key}`}>
          Work details <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id={`stop-work-${stop.key}`}
          rows={2}
          maxLength={500}
          value={stop.work_details}
          onChange={(e) => {
            const work_details = e.target.value;
            onChange((s) => ({ ...s, work_details }));
          }}
          placeholder="The CSM can add these later"
        />
      </div>
    </li>
  );
}
