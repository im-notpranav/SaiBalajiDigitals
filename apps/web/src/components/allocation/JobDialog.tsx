import { NameText } from "@/components/common/NameText";
import { ClientName } from "@/components/common/ClientName";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronsUpDown, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { isViewOnly, useAuth } from "@/lib/auth-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  PLACE_LABELS,
  apiErrorMessage,
  approveCustomJob,
  createWorkJob,
  fetchOrderOptions,
  fetchLeave,
  fetchWorkJobs,
  firstStores,
  formatJobDates,
  printedStoreIds,
  printingBlock,
  todayIST,
  updateWorkJob,
  type AreaLocality,
  type CustomJobRequest,
  type FieldRole,
  type JobConflict,
  type LeaveClash,
  type OrderOption,
  type SubVendor,
  type WorkJob,
  type WorkJobInput,
} from "@/api/allocation";
import { setStorePrinting } from "@/api/orders";
import { createRoutePlan, type RouteSuggestion } from "@/api/routePlan";
import { TripStopsPicker, TripStopsView, stopStoreIds } from "./TripStops";
import { TeamPicker, teamShortfall } from "./TeamPicker";
import { areasQuery, csmOptionsQuery, fieldStaffQuery } from "./jobLookups";

interface Form {
  /** A custom job: a store name and an area, and no order or CSM (owner, 2026-12-27). */
  custom: boolean;
  custom_name: string;
  order: Pick<OrderOption, "id" | "order_no" | "client_name" | "stores"> | null;
  store_ids: number[];
  start_date: string;
  end_date: string;
  work_details: string;
  locality: AreaLocality | null;
  area_name: string;
  csm_user_id: number | null;
  csm2_code_id: number | null;
  member_ids: number[];
  member_roles?: Record<number, FieldRole>;
  vendor: SubVendor | null;
  /** Roles marked Required; a role with people on it counts as required anyway. */
  required: Record<FieldRole, boolean>;
  /** Empty dropdowns opened with "+" under each role. */
  blanks: Record<FieldRole, number>;
  /** Kept as they were on an older job; no longer asked for (owner, 2026-12-20). */
  route: string;
  extra_tag: string;
  instructions: string;
  /** Other orders the same team visits on the same day, after this one (a new job only). */
  stops: RouteSuggestion[];
}

const blankForm = (start: string, members: number[] = []): Form => ({
  custom: false,
  custom_name: "",
  order: null,
  store_ids: [],
  start_date: start,
  end_date: start,
  work_details: "",
  locality: null,
  area_name: "",
  csm_user_id: null,
  csm2_code_id: null,
  member_ids: members,
  vendor: null,
  // Every role starts as Not required (Q17); a person pre-picked from the grid makes theirs required.
  required: { PASTER: false, HELPER: false, DRIVER: false },
  blanks: { PASTER: 0, HELPER: 0, DRIVER: 0 },
  route: "",
  extra_tag: "",
  instructions: "",
  stops: [],
});

const formFromRequest = (r: CustomJobRequest): Form => ({
  ...blankForm(r.work_date, [r.user.id]),
  custom: true,
  custom_name: r.name,
  area_name: r.area.name,
  work_details: r.work_details ?? "",
});

const formFromJob = (job: WorkJob): Form => ({
  custom: !!job.custom_name,
  custom_name: job.custom_name ?? "",
  order: job.order && {
    id: job.order.id,
    order_no: job.order.order_no,
    client_name: job.order.client_name,
    stores: job.stores,
  },
  store_ids: job.stores.map((s) => s.id),
  start_date: job.start_date,
  end_date: job.end_date,
  work_details: job.work_details ?? "",
  locality: job.locality,
  area_name: job.area?.name ?? "",
  csm_user_id: job.csm?.id ?? null,
  csm2_code_id: job.csm2_code?.id ?? null,
  member_ids: job.members.map((m) => m.user_id),
  vendor: job.sub_vendor && { ...job.sub_vendor },
  member_roles: Object.fromEntries(job.members.map((m) => [m.user_id, m.slot_role])),
  // The roles the job already has show as Required with their people.
  required: {
    PASTER: job.members.some((m) => m.slot_role === "PASTER"),
    HELPER: job.members.some((m) => m.slot_role === "HELPER"),
    DRIVER: job.members.some((m) => m.slot_role === "DRIVER"),
  },
  blanks: { PASTER: 0, HELPER: 0, DRIVER: 0 },
  route: job.route ?? "",
  extra_tag: job.extra_tag ?? "",
  instructions: job.instructions ?? "",
  stops: [],
});

/**
 * Create or edit a field job. The order, location and work details may all come later. Shows
 * who is already booked over the chosen dates while the team is being picked; picking them
 * books both jobs, with a warning. If the API still refuses with a clash (someone else booked
 * them a moment ago) lists the clashes with a one-click "book anyway".
 */
export function JobDialog({
  open,
  onClose,
  job,
  defaultDate,
  defaultMemberIds,
  defaultOrderNo,
  request,
}: {
  open: boolean;
  onClose: () => void;
  job?: WorkJob | null;
  defaultDate?: string;
  /** Starts a new job on this order (e.g. from the order's own page). */
  defaultOrderNo?: string;
  /** Pre-ticks these people on a new job (e.g. from an empty grid cell). */
  defaultMemberIds?: number[];
  /** A custom job asked for by field staff: saving approves it with what the form says. */
  request?: CustomJobRequest | null;
}) {
  const qc = useQueryClient();
  const role = useAuth().user?.role;
  const viewOnly = isViewOnly(role);
  /** The PM (or an admin) may mark a store direct install from here (2026-12-13). */
  const canMarkDirect = !viewOnly && (role === "OPERATION_MANAGER" || role === "ADMIN");
  const startForm = () =>
    job ? formFromJob(job) : request ? formFromRequest(request) : blankForm(defaultDate ?? todayIST(), defaultMemberIds);
  const [form, setForm] = useState<Form>(startForm);
  const [conflicts, setConflicts] = useState<JobConflict[]>([]);
  const [leaveConflicts, setLeaveConflicts] = useState<LeaveClash[]>([]);

  // Reset the form when the dialog opens (or is pointed at another job or date). This runs
  // during render, not in an effect, so the first frame of the dialog already holds the right
  // dates: an effect would paint once with the old form, fetch who is busy on the wrong days,
  // then render again in the middle of the opening animation.
  const [openedFor, setOpenedFor] = useState<{ job?: WorkJob | null; date?: string; request?: CustomJobRequest | null } | null>(null);
  if (open && (!openedFor || openedFor.job !== job || openedFor.date !== defaultDate || openedFor.request !== request)) {
    setOpenedFor({ job, date: defaultDate, request });
    setForm(startForm());
    setConflicts([]);
    setLeaveConflicts([]);
  } else if (!open && openedFor) {
    setOpenedFor(null);
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const { data: areaData } = useQuery({ ...areasQuery, enabled: open });
  const { data: csmData } = useQuery({ ...csmOptionsQuery, enabled: open });
  const { data: staffData } = useQuery({ ...fieldStaffQuery, enabled: open });

  const csms = csmData?.csms ?? [];
  // A CSM since made inactive still shows on their old job, in its alphabetical place.
  const csmChoices = [
    ...csms,
    ...(job?.csm && !csms.some((c) => c.id === job.csm!.id) ? [job.csm] : []),
  ].sort((a, b) => a.name.localeCompare(b.name));
  /** The order's creator, when a CSM: the order fills the CSM dropdown with them. */
  const csmOfOrder = (createdBy: number | null, current: number | null) =>
    csms.some((c) => c.id === createdBy) ? createdBy : current;

  // An edited job only carries the stores it covers; fetch the order for the full list. A
  // new job started from an order page fetches that order the same way.
  const lookupNo = job?.order?.order_no ?? defaultOrderNo;
  const { data: editOrder } = useQuery({
    queryKey: ["work-jobs", "order-options", lookupNo],
    queryFn: () => fetchOrderOptions(lookupNo!),
    enabled: open && !!lookupNo,
  });
  useEffect(() => {
    if (!open) return;
    if (job) {
      const full = editOrder?.orders.find((o) => o.id === job.order?.id);
      if (full) setForm((f) => (f.order?.id === full.id ? { ...f, order: full } : f));
      return;
    }
    const preset = editOrder?.orders.find((o) => o.order_no === defaultOrderNo);
    if (preset)
      setForm((f) =>
        f.order
          ? f.order.id === preset.id
            ? { ...f, csm_user_id: f.csm_user_id ?? csmOfOrder(preset.created_by, null) }
            : f
          : withOrderArea(
              {
                ...f,
                order: preset,
                store_ids: firstStores(preset),
                csm_user_id: csmOfOrder(preset.created_by, f.csm_user_id),
              },
              preset,
            ),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- csmOfOrder only reads csmData
  }, [editOrder, job, open, defaultOrderNo, csmData]);

  const end = form.end_date || form.start_date;
  const datesValid = !!form.start_date && end >= form.start_date;

  // Who is already booked over these dates (other jobs only), to mark them in the picker.
  const { data: overlapData, isPending: overlapPending } = useQuery({
    queryKey: ["work-jobs", "list", { from: form.start_date, to: end }],
    queryFn: () => fetchWorkJobs({ from: form.start_date, to: end }),
    enabled: open && datesValid,
  });
  const busy = useMemo(() => {
    const map = new Map<number, string[]>();
    // The other stops of the same Route Plan share this day on purpose (D19): they are not a clash,
    // and counting them would make saving stop 1 give up the plan's hold on the team's day.
    const plan = (job as { route_plan_id?: number | null } | undefined)?.route_plan_id ?? null;
    for (const j of overlapData?.jobs ?? []) {
      if (j.id === job?.id || j.status === "CANCELLED") continue;
      if (plan != null && (j as { route_plan_id?: number | null }).route_plan_id === plan) continue;
      for (const m of j.members)
        map.set(m.user_id, [
          ...(map.get(m.user_id) ?? []),
          `${j.order?.order_no ?? j.custom_name ?? "a job with no order"} (${formatJobDates(j.start_date, j.end_date)})`,
        ]);
    }
    return map;
  }, [overlapData, job]);

  // Who is on approved leave over these dates. Leave is a hard stop, so they cannot be picked.
  const { data: leaveData, isPending: leavePending } = useQuery({
    queryKey: ["leave", "list", { from: form.start_date, to: end, status: "APPROVED" }],
    queryFn: () => fetchLeave({ from: form.start_date, to: end, status: "APPROVED" }),
    enabled: open && datesValid,
  });
  // Until both answers are in for these dates, nobody can be called free or busy.
  const checking = datesValid && (overlapPending || leavePending);
  const onLeave = useMemo(() => {
    const map = new Map<number, string>();
    for (const l of leaveData?.leave ?? [])
      map.set(l.user.id, formatJobDates(l.from_date, l.to_date));
    return map;
  }, [leaveData]);

  // Only the admin adds area names (Master Library), so the form picks from the active ones.
  /** Under one choice of Base City, or all of them for a custom job. */
  const areaNames = (locality: AreaLocality | null) =>
    (areaData?.areas ?? [])
      .filter((a) => a.is_active && (locality === null || a.locality === locality))
      .map((a) => a.name)
      .sort((a, b) => a.localeCompare(b));
  const staff = (staffData?.staff ?? []).filter(
    (s) => s.is_active || form.member_ids.includes(s.id),
  ).map(s => ({ ...s, role: form.member_roles?.[s.id] ?? s.role }));
  const chosen = staff.filter((s) => form.member_ids.includes(s.id));
  const roleCount = (r: FieldRole) => chosen.filter((s) => s.role === r).length;
  const clashing = chosen.filter((s) => busy.has(s.id));
  const chosenOnLeave = chosen.filter((s) => onLeave.has(s.id));
  // A grid cell can start a job with someone already on it, which makes their role required.
  const requiredOf = (r: FieldRole) => form.required[r] || roleCount(r) > 0;
  const required = { PASTER: requiredOf("PASTER"), HELPER: requiredOf("HELPER"), DRIVER: requiredOf("DRIVER") };

  const trip = !job && !form.custom && !!form.order && form.stops.length > 0;
  const vendorFields = { sub_vendor_name: form.vendor?.name.trim() || null, sub_vendor_phone: form.vendor?.phone.trim() || null };
  const save = useMutation({
    mutationFn: async (allowOverride?: boolean) => {
      if (trip && form.order) {
        // A trip: this job and each added stop become jobs on one Route Plan, in this order.
        // Each stop's CSM is its own order's CSM (the API takes it from the order).
        const made = await createRoutePlan({
          date: form.start_date,
          member_ids: form.member_ids,
          member_roles: form.member_roles,
          ...vendorFields,
          allow_double_booking: allowOverride ?? clashing.length > 0,
          stops: [
            {
              order_id: form.order.id,
              store_ids: form.store_ids,
              area_name: form.area_name.trim() || null,
              locality: form.locality,
              work_details: form.work_details.trim() || null,
              extra_tag: form.extra_tag.trim() || null,
              csm_user_id: form.csm_user_id,
            },
            ...form.stops.map((s) => ({ order_id: s.id, store_ids: stopStoreIds(s) })),
          ],
        });
        return made.jobs[0];
      }
      const body: WorkJobInput = {
        order_id: form.custom ? null : (form.order?.id ?? null),
        custom_name: form.custom ? form.custom_name.trim() : null,
        store_ids: form.custom ? [] : form.store_ids,
        start_date: form.start_date,
        end_date: end,
        csm_user_id: form.custom ? null : form.csm_user_id,
        csm2_code_id: form.csm2_code_id,
        work_details: form.work_details.trim() || null,
        // The listed area says whether a custom job is in the Base City.
        locality: form.custom ? null : form.locality,
        area_name: form.area_name.trim() || null,
        route: form.route.trim() || null,
        extra_tag: form.extra_tag.trim() || null,
        instructions: form.instructions.trim() || null,
        // Picking someone already booked is the go-ahead to book both jobs.
        allow_double_booking: allowOverride ?? clashing.length > 0,
        member_ids: form.member_ids,
        member_roles: form.member_roles,
        ...vendorFields,
      };
      return request ? approveCustomJob(request.id, body) : job ? updateWorkJob(job.id, body) : createWorkJob(body);
    },
    onSuccess: (saved) => {
      const on = saved.order ? ` on ${saved.order.order_no}` : saved.custom_name ? ` at ${saved.custom_name}` : "";
      toast.success(
        trip
          ? `Trip of ${form.stops.length + 1} stops assigned. Each stop's CSM has been told.`
          : job
          ? `Job${on} updated`
          : saved.members.length
            ? `Job${on} assigned to ${saved.members.length} ${saved.members.length === 1 ? "person" : "people"}`
            : saved.sub_vendor
              ? `Job${on} given to ${saved.sub_vendor.name}`
              : `Job${on} saved. No team yet.`,
      );
      qc.invalidateQueries({ queryKey: ["work-jobs"] });
      qc.invalidateQueries({ queryKey: ["custom-jobs"] });
      // The tracker and its "Ready, no team yet" list count the order's open jobs.
      qc.invalidateQueries({ queryKey: ["production-tracker"] });
      onClose();
    },
    onError: (err: unknown) => {
      const data = (
        err as { response?: { data?: { conflicts?: unknown; leave_conflicts?: unknown } } }
      )?.response?.data;
      setConflicts(Array.isArray(data?.conflicts) ? (data.conflicts as JobConflict[]) : []);
      setLeaveConflicts(
        Array.isArray(data?.leave_conflicts) ? (data.leave_conflicts as LeaveClash[]) : [],
      );
      toast.error(apiErrorMessage(err, "Could not save the job"));
    },
  });

  // A team goes only to printed stores (owner, 2026-12-12). An older job keeps its order and
  // stores without this check, as the API does.
  const keepsStores =
    !!job &&
    job.order?.id === form.order?.id &&
    job.stores.length === form.store_ids.length &&
    job.stores.every((s) => form.store_ids.includes(s.id));
  const printing = keepsStores || form.custom ? null : printingBlock(form.order, form.store_ids);

  // What is still missing, said next to the save button rather than left to guess.
  const missing = form.custom && form.custom_name.trim().length < 2
    ? "Write the store name."
    : form.custom && !form.area_name
    ? "Pick the area."
    : !form.custom && !form.csm_user_id
    ? "Pick the CSM."
    : !datesValid
      ? "Fix the dates."
      : trip && end !== form.start_date
        ? "A trip is one day: set the end date to the start date."
        : trip && form.member_ids.length === 0 && !form.vendor
          ? "Pick the team for the trip."
          : (teamShortfall(roleCount, requiredOf, form.vendor) ??
        // Saving before this is known could book someone twice without the warning showing.
        (checking ? "Checking who is free on these dates…" : null));
  const canSave = !missing;

  const roleOf = (id: number) => staff.find((s) => s.id === id)?.role;

  /**
   * A new team. A role that had people stays Required even when its last person is taken off,
   * so its dropdown stays open and the hint asks for someone, or for "Not required".
   */
  const setTeam = (ids: number[]) => {
    setForm((f) => {
      const had = (r: FieldRole) => f.member_ids.some((id) => roleOf(id) === r);
      return {
        ...f,
        member_ids: ids,
        required: {
          PASTER: f.required.PASTER || had("PASTER"),
          HELPER: f.required.HELPER || had("HELPER"),
          DRIVER: f.required.DRIVER || had("DRIVER"),
        },
      };
    });
    setConflicts([]);
    setLeaveConflicts([]);
  };

  /** Saying a role is not required takes its people off the team. */
  const setRoleRequired = (role: FieldRole, on: boolean) => {
    setForm((f) => ({
      ...f,
      member_ids: on ? f.member_ids : f.member_ids.filter((id) => roleOf(id) !== role),
      required: { ...f.required, [role]: on },
      blanks: { ...f.blanks, [role]: 0 },
    }));
    if (!on) {
      setConflicts([]);
      setLeaveConflicts([]);
    }
  };

  const setBlanks = (role: FieldRole, n: number) =>
    setForm((f) => ({ ...f, blanks: { ...f.blanks, [role]: Math.max(0, n) } }));

  /**
   * Pressing the chosen location again clears it, since the location is optional. Switching
   * between Hyderabad and Non-local keeps the area only if it is listed under the new choice.
   */
  const pickLocality = (l: AreaLocality) =>
    setForm((f) =>
      f.locality === l
        ? { ...f, locality: null, area_name: "" }
        : {
            ...f,
            locality: l,
            area_name: areaNames(l).some((n) => n.toLowerCase() === f.area_name.toLowerCase())
              ? f.area_name
              : "",
          },
    );

  const changeOrder = (o: OrderOption | null) =>
    setForm((f) =>
      withOrderArea(
        {
          ...f,
          order: o,
          store_ids: o ? firstStores(o) : [],
          // Nearby stops are found from the first order's area, so a new order starts over.
          stops: [],
          csm_user_id: o ? csmOfOrder(o.created_by, f.csm_user_id) : f.csm_user_id,
        },
        o,
      ),
    );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">
            {request
              ? `Custom job for ${request.user.name}`
              : job
              ? `${viewOnly ? "Job" : "Edit the job"}${job.order ? ` on ${job.order.order_no}` : job.custom_name ? ` at ${job.custom_name}` : ""}`
              : "New field job"}
          </DialogTitle>
          <DialogDescription>
            {viewOnly
              ? "View only. You can see the job but not change it."
              : request
              ? "Change what you need. Saving approves it and tells the team."
              : job
              ? "Changes are recorded in the audit log, and anyone added or removed is told."
              : "The team is notified as soon as the job is saved."}
          </DialogDescription>
        </DialogHeader>

        {/* The Operations Head sees every field, but none of them can be changed. */}
        <fieldset disabled={viewOnly} className="contents">
        <div className="grid gap-5 py-1">
          {/* Kept on an existing job: an order's job does not turn into a custom one. */}
          {!job && !request && !defaultOrderNo && (
            <div role="radiogroup" aria-label="Kind of job" className="grid grid-cols-2 gap-1 rounded-xl border bg-muted/40 p-1 text-sm sm:max-w-sm">
              {([false, true] as const).map((custom) => (
                <button
                  key={String(custom)}
                  type="button"
                  role="radio"
                  aria-checked={form.custom === custom}
                  onClick={() => setForm((f) => (f.custom === custom ? f : { ...f, custom, locality: null, area_name: "", order: null, store_ids: [], stops: [] }))}
                  className={cn(
                    "min-h-9 rounded-lg px-3 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    form.custom === custom ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {custom ? "Custom job" : "Order job"}
                </button>
              ))}
            </div>
          )}
          {form.custom && (
            <section className="grid gap-3 sm:grid-cols-2">
              <div className="grid content-start gap-2">
                <Label htmlFor="job-custom">Store name</Label>
                <Input id="job-custom" maxLength={100} value={form.custom_name} onChange={(e) => set("custom_name", e.target.value)} />
              </div>
              <div className="grid content-start gap-2">
                <Label>Area</Label>
                <AreaNamePicker names={areaNames(null)} value={form.area_name} placeholder="Pick the area" onChange={(name) => set("area_name", name)} />
              </div>
            </section>
          )}
          {/* Order and CSM */}
          {!form.custom && <section className="grid gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>
                  Order <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <OrderPicker value={form.order} onChange={changeOrder} />
              </div>
              <div className="grid gap-2">
                <Label>CSM</Label>
                <Select
                  value={form.csm_user_id ? String(form.csm_user_id) : undefined}
                  onValueChange={(v) => set("csm_user_id", Number(v))}
                >
                  <SelectTrigger aria-label="CSM">
                    <SelectValue placeholder="Pick the CSM" />
                  </SelectTrigger>
                  <SelectContent>
                    {csmChoices.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {form.order && form.order.stores.length > 0 && (
              <div className="grid gap-2">
                <Label>
                  Stores covered{" "}
                  <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <div className="grid max-h-40 gap-1 overflow-y-auto rounded-xl border p-2 sm:grid-cols-2">
                  {form.order.stores.map((s) => (
                    <label
                      key={s.id}
                      className={cn(
                        "flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/50",
                        s.ready === false && !form.store_ids.includes(s.id) && "cursor-not-allowed opacity-60",
                      )}
                    >
                      <Checkbox
                        className="mt-0.5"
                        disabled={s.ready === false && !form.store_ids.includes(s.id)}
                        checked={form.store_ids.includes(s.id)}
                        onCheckedChange={(c) =>
                          set(
                            "store_ids",
                            c
                              ? [...form.store_ids, s.id]
                              : form.store_ids.filter((x) => x !== s.id),
                          )
                        }
                      />
                      <span className="min-w-0">
                        <span className="font-medium">
                          {s.s_no}. {s.store_name}
                        </span>
                        <StoreTag store={s} />
                        {canMarkDirect && s.ready === false && !s.installed && form.order && (
                          <DirectInstallButton
                            orderId={form.order.id}
                            store={s}
                            onDone={() => {
                              setForm((f) => {
                                if (!f.order) return f;
                                const stores = f.order.stores.map((x) =>
                                  x.id === s.id ? { ...x, ready: true, no_printing: true } : x,
                                );
                                const ready = stores.filter((x) => !x.installed).every((x) => x.ready !== false);
                                return { ...f, order: { ...f.order, stores, ready } };
                              });
                              qc.invalidateQueries({ queryKey: ["work-jobs", "order-options"] });
                              qc.invalidateQueries({ queryKey: ["production-tracker"] });
                            }}
                          />
                        )}
                        {s.location && (
                          <span className="block truncate text-xs text-muted-foreground">
                            <NameText>{s.location}</NameText>
                          </span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {/* Other orders on the same trip (in place of the old "second CSM code"). */}
            {!viewOnly && !job && form.order && (
              <TripStopsPicker
                key={form.order.id}
                orderId={form.order.id}
                orderNo={form.order.order_no}
                stops={form.stops}
                onChange={(stops) => set("stops", stops)}
                oneDay={end === form.start_date}
              />
            )}
            {job && <TripStopsView job={job} sameDay={overlapData?.jobs ?? []} />}
          </section>}

          {/* When */}
          <section className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="job-start">Start date</Label>
              <Input
                id="job-start"
                type="date"
                value={form.start_date}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    start_date: e.target.value,
                    end_date: f.end_date < e.target.value ? e.target.value : f.end_date,
                  }))
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="job-end">End date</Label>
              <Input
                id="job-end"
                type="date"
                value={form.end_date}
                min={form.start_date}
                onChange={(e) => set("end_date", e.target.value)}
              />
              {!datesValid && (
                <p className="text-xs text-destructive">
                  End date must be on or after the start date.
                </p>
              )}
            </div>
          </section>

          {/* Team */}
          <section className="grid gap-3">
            <TeamPicker
              staff={staff}
              selected={form.member_ids}
              required={required}
              blanks={form.blanks}
              busy={busy}
              onLeave={onLeave}
              checking={checking}
              onChange={setTeam}
              onPickRole={(id, role) => setForm(f => ({ ...f, member_roles: { ...f.member_roles, [id]: role } }))}
              onRequired={setRoleRequired}
              onBlanks={setBlanks}
              vendor={form.vendor}
              onVendor={(vendor) => setForm((f) => ({ ...f, vendor }))}
              driverAside={
                // Where: on the Driver row, as the driver is the one who needs to know.
                <div className="grid content-start gap-2">
                  {!form.custom && <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label>
                      Location{" "}
                      <span className="font-normal text-muted-foreground">(optional)</span>
                    </Label>
                    <div
                      role="radiogroup"
                      aria-label="Location"
                      className="inline-flex rounded-xl border bg-muted/40 p-1 text-sm"
                    >
                      {(["LOCAL", "NON_LOCAL"] as const).map((l) => (
                        <button
                          key={l}
                          type="button"
                          role="radio"
                          aria-checked={form.locality === l}
                          onClick={() => pickLocality(l)}
                          className={cn(
                            "min-h-8 rounded-lg px-3 font-medium transition-colors",
                            form.locality === l
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {PLACE_LABELS[l]}
                        </button>
                      ))}
                    </div>
                  </div>}
                  {!form.custom && form.locality && (
                    <AreaNamePicker
                      names={areaNames(form.locality)}
                      value={form.area_name}
                      onChange={(name) => set("area_name", name)}
                    />
                  )}
                  <div className="flex items-center gap-2">
                    <Label htmlFor="job-tag" className="shrink-0">
                      Grid tag <span className="font-normal text-muted-foreground">(optional)</span>
                    </Label>
                    <Input
                      id="job-tag"
                      value={form.extra_tag}
                      maxLength={20}
                      onChange={(e) => set("extra_tag", e.target.value.toUpperCase())}
                      placeholder="e.g. CN"
                      className="h-9 w-28"
                    />
                  </div>
                </div>
              }
            />
            {chosenOnLeave.length > 0 && (
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {chosenOnLeave.map((s) => `${s.name} (${onLeave.get(s.id)})`).join(", ")}{" "}
                {chosenOnLeave.length === 1 ? "is" : "are"} on leave over these dates.
              </p>
            )}
            {clashing.length > 0 && (
              <p className="flex items-start gap-1.5 text-xs text-amber-600">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {clashing.map((s) => s.name).join(", ")} already{" "}
                {clashing.length === 1 ? "has" : "have"} work on these dates. Saving books both
                jobs.
              </p>
            )}
          </section>

          {/* One box for the team (owner, 2026-12-20): the field app shows it at the top of the job. */}
          <section className="grid gap-2">
            <Label htmlFor="job-work">
              Work details for the team{" "}
              <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id="job-work"
              rows={2}
              value={form.work_details}
              maxLength={500}
              onChange={(e) => set("work_details", e.target.value)}
              placeholder="What the team does there, and anything they should know."
            />
            {form.instructions && (
              <p className="text-xs text-muted-foreground">
                Earlier instructions, still shown to the team: {form.instructions}
              </p>
            )}
          </section>

          {/* An older job still shows what was typed in the fields since dropped (owner, 2026-12-20). */}
          {job && (job.route || job.csm2_code) && (
            <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              Entered earlier:
              {job.route ? ` route ${job.route}` : ""}
              {job.route && job.csm2_code ? " ·" : ""}
              {job.csm2_code
                ? ` second CSM ${job.csm2_code.user?.name ?? job.csm2_code.code} (${job.csm2_code.code})`
                : ""}
            </p>
          )}

          {leaveConflicts.length > 0 && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <div className="mb-2 flex items-center gap-2 font-medium text-destructive">
                <AlertTriangle className="h-4 w-4" /> On leave
              </div>
              <ul className="grid gap-1">
                {leaveConflicts.map((l) => (
                  <li key={l.leave_id}>
                    <span className="font-medium">{l.name}</span> is on leave{" "}
                    {formatJobDates(l.from_date, l.to_date)}
                    {l.reason ? ` (${l.reason})` : ""}. Take them off the team or change the dates.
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
                    <span className="font-medium">{c.name}</span> is on{" "}
                    {c.order_no ?? c.custom_name ?? "a job with no order"} (
                    {formatJobDates(c.start_date, c.end_date)})
                    {c.work_details ? ` — ${c.work_details}` : ""}
                  </li>
                ))}
              </ul>
              <Button
                size="sm"
                variant="outline"
                disabled={save.isPending}
                onClick={() => save.mutate(true)}
              >
                Book anyway as a 2nd job
              </Button>
            </div>
          )}
        </div>
        </fieldset>

        {printing && !viewOnly && (
          <p className="rounded-md border border-orange-300 bg-orange-50 px-3 py-2 text-xs text-orange-800 dark:border-orange-500/40 dark:bg-orange-500/10 dark:text-orange-200" role="status">
            {printing}
          </p>
        )}
        <DialogFooter className="items-center gap-2 sm:gap-2">
          {!canSave && !viewOnly && (
            <p className="mr-auto text-xs text-muted-foreground" aria-live="polite">
              {missing}
            </p>
          )}
          <Button variant="outline" onClick={onClose}>
            {viewOnly ? "Close" : "Cancel"}
          </Button>
          {!viewOnly && (
            <Button onClick={() => save.mutate(undefined)} disabled={!canSave || save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {request ? "Approve job" : job ? "Save changes" : trip ? `Assign trip (${form.stops.length + 1} stops)` : "Assign job"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Pickers
// ---------------------------------------------------------------------------

/**
 * Where an order is, short enough for one line of the picker: "Kothrud, Pune · Base City" from its
 * listed area, else the first store location as typed, else "No location".
 */
function orderPlace(o: Pick<OrderOption, "area" | "stores">): string {
  if (o.area) {
    const { name, district, locality } = o.area;
    const where =
      district && district.trim().toLowerCase() !== name.trim().toLowerCase() ? `${name}, ${district}` : name;
    return `${where} · ${PLACE_LABELS[locality]}`;
  }
  return o.stores.map((s) => s.location?.trim()).find(Boolean) ?? "No location";
}

/**
 * A store still printing that in fact needs none: the PM marks it direct install here, so a
 * team can go now (2026-12-13). Its lines then leave the printing queue.
 */
function DirectInstallButton({ orderId, store, onDone }: { orderId: number; store: { id: number; store_name: string }; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      title="Its lines are fitted as they are. A team can be booked now."
      className="ml-1.5 cursor-pointer text-[10px] font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        setBusy(true);
        try {
          await setStorePrinting(orderId, store.id, true);
          toast.success(`${store.store_name} marked direct install`);
          onDone();
        } catch (err) {
          toast.error(apiErrorMessage(err, "Couldn't mark direct install"));
        } finally {
          setBusy(false);
        }
      }}
    >
      No printing needed
    </button>
  );
}

/** "Printing" or "Installed" beside a store name, so the PM sees why a store cannot be ticked. */
export function StoreTag({ store }: { store: { ready?: boolean; installed?: boolean; no_printing?: boolean; again?: number } }) {
  if (store.installed)
    return <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Installed</span>;
  if (store.again && store.ready !== false)
    return <span className="ml-1.5 rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-700 dark:text-violet-300">Reprint or warranty work</span>;
  if (store.no_printing)
    return (
      <span className="ml-1.5 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
        No printing
      </span>
    );
  if (store.ready === false)
    return (
      <span className="ml-1.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-400">
        Printing
      </span>
    );
  return null;
}

/** The order's Base City / Out of Base City and area for the job form, unless one is already picked by hand. */
const withOrderArea = <F extends { locality: AreaLocality | null; area_name: string }>(
  f: F,
  o: OrderOption | null,
): F => (o?.area && !f.locality ? { ...f, locality: o.area.locality, area_name: o.area.name } : f);

export function OrderPicker({
  value,
  onChange,
}: {
  value: Form["order"];
  onChange: (o: OrderOption | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching } = useQuery({
    queryKey: ["work-jobs", "order-options", debounced],
    queryFn: () => fetchOrderOptions(debounced),
    enabled: open,
  });

  return (
    <div className="flex items-start gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            className="h-auto min-h-10 min-w-0 flex-1 justify-between rounded-xl py-2 text-left font-normal"
          >
            {value ? (
              <span className="min-w-0 truncate">
                <span className="font-mono font-semibold">{value.order_no}</span> ·{" "}
                <ClientName name={value.client_name} />
              </span>
            ) : (
              <span className="truncate text-muted-foreground">
                Search by order no, client or store
              </span>
            )}
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] min-w-72 p-0"
          align="start"
        >
          <Command shouldFilter={false}>
            <CommandInput value={q} onValueChange={setQ} placeholder="ORD26…, client or store" />
            <CommandList>
              {isFetching && !data ? (
                <div className="p-4 text-center text-sm text-muted-foreground">Searching…</div>
              ) : (
                <CommandEmpty>No orders found.</CommandEmpty>
              )}
              <CommandGroup>
                {(data?.orders ?? []).map((o) => (
                  <CommandItem
                    key={o.id}
                    value={String(o.id)}
                    onSelect={() => {
                      onChange(o);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn(
                        "mr-2 h-4 w-4",
                        value?.id === o.id ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        <span className="font-mono font-semibold">{o.order_no}</span> ·{" "}
                        <ClientName name={o.client_name} />
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        <span className="font-medium text-foreground/80">{orderPlace(o)}</span>
                        {" · "}
                        {o.stores.length} store{o.stores.length === 1 ? "" : "s"} · {o.status}
                        {o.creator_name ? ` · ${o.creator_name}` : ""}
                      </div>
                      {o.ready === false && (
                        <div className="mt-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                          {printedStoreIds(o).length
                            ? `Part printed: ${printedStoreIds(o).length} of ${o.stores.filter((s) => !s.installed).length} stores ready`
                            : "Printing not finished: no team yet"}
                        </div>
                      )}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-10 w-10 shrink-0"
          aria-label="Remove the order"
          onClick={() => onChange(null)}
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}

/**
 * Pick an area from the active list. New names are not typed here: the admin adds them in the
 * Master Library (Q25), and the API refuses a name it does not know.
 */
export function AreaNamePicker({
  names,
  value,
  onChange,
  placeholder = "Pick an area (optional)",
}: {
  placeholder?: string;
  /** Alphabetical. */
  names: string[];
  value: string;
  onChange: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const pick = (name: string) => {
    onChange(name);
    setOpen(false);
  };
  return (
    <div className="flex items-start gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            className="min-w-0 flex-1 justify-between rounded-xl font-normal"
          >
            {value ? (
              <span className="truncate"><NameText>{value}</NameText></span>
            ) : (
              <span className="text-muted-foreground">{placeholder}</span>
            )}
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0"
          align="start"
        >
          <Command>
            <CommandInput maxLength={100} placeholder="Search areas" />
            <CommandList>
              <CommandEmpty className="px-3 py-4 text-center text-sm text-muted-foreground">
                {names.length
                  ? "No area matches. Ask the admin to add it in Master Library."
                  : "No areas listed here yet. Ask the admin to add them in Master Library."}
              </CommandEmpty>
              <CommandGroup>
                {names.map((n) => (
                  <CommandItem key={n} value={n} onSelect={() => pick(n)}>
                    <Check
                      className={cn("mr-2 h-4 w-4", value === n ? "opacity-100" : "opacity-0")}
                    />
                    {n}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-10 w-10 shrink-0"
          aria-label="Clear the area name"
          onClick={() => onChange("")}
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
