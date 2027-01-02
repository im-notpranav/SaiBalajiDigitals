import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { addEntry, addRepeating, fetchReceivers, giveJob, updateEntry, updateRepeating, type Entry, type Repeat, type RepeatingJob } from "@/api/daySheets";
import { PickList } from "@/components/common/PickList";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth-store";
import { useBranchPick } from "@/lib/branch";
import { roleLabel, ROLES } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Chip } from "./Chip";
import { DAY_RE, ordinal, shift, shortDay, todayIst } from "./days";

const localInput = (iso: string | null) => (iso ? format(new Date(iso), "yyyy-MM-dd'T'HH:mm") : "");
/** When a job comes. Weekly is one day of the week, Chosen Days several; both are kept as WEEKLY. */
type When = Exclude<Repeat, "CUSTOM"> | "ONCE" | "DAYS" | "EVERY";
const WHENS: { value: When; label: string }[] = [
  { value: "ONCE", label: "One Date" },
  { value: "DAILY", label: "Daily" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "DAYS", label: "Chosen Days" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "EVERY", label: "Every Few Days" },
];
const SAVED_AS: Record<When, Repeat | null> = { ONCE: null, DAILY: "DAILY", WEEKLY: "WEEKLY", DAYS: "WEEKLY", MONTHLY: "MONTHLY", EVERY: "CUSTOM" };
const whenOf = (r: RepeatingJob): When => (r.repeat === "CUSTOM" ? "EVERY" : r.repeat === "WEEKLY" && r.weekdays.length > 1 ? "DAYS" : r.repeat);
/** Whose groups an Accountant may give a job to (owner, 2027-01-02); the API holds them to it. */
const ACCOUNTANT_GIVES = ["CSM", "ACCOUNTS", "COST_CONTROL_MANAGER"];
const WEEKDAYS = [[1, "Mon", "Monday"], [2, "Tue", "Tuesday"], [3, "Wed", "Wednesday"], [4, "Thu", "Thursday"], [5, "Fri", "Friday"], [6, "Sat", "Saturday"], [0, "Sun", "Sunday"]] as const;
const flip = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** What is being written: a job of one's own, one that repeats, or one the Admin or an Accountant gives to others. */
export interface JobForm {
  entry?: Entry;
  repeating?: RepeatingJob;
  /** Starts as a repeating one. */
  repeat?: boolean;
  /** It is given, to these people to begin with. */
  give?: number[];
}

export function JobDialog({ form, day, onClose, onSaved }: { form: JobForm; day: string; onClose: () => void; onSaved: () => void }) {
  const { entry, repeating } = form;
  const give = !!form.give;
  const from = entry ?? repeating;
  const { user } = useAuth();
  const { branch } = useBranchPick();
  const people = useQuery({ queryKey: ["day-sheets", "receivers", branch?.id ?? null], queryFn: fetchReceivers, enabled: give });
  const [to, setTo] = useState<number[]>(form.give ?? []);
  const [roles, setRoles] = useState<string[]>([]);
  const [when, setWhen] = useState<When>(repeating ? whenOf(repeating) : form.repeat ? "DAILY" : "ONCE");
  const [weekdays, setWeekdays] = useState<number[]>(repeating?.weekdays ?? []);
  const [f, setF] = useState({
    note: from?.note ?? "",
    order_no: from?.order_no ?? "",
    client_name: from?.client_name ?? "",
    area: from?.area ?? "",
    remarks: from?.remarks ?? "",
    remind_at: localInput(entry?.remind_at ?? null),
    starts_on: repeating?.next_day ?? (give || form.repeat ? todayIst() : day),
    time: repeating?.time ?? "09:00",
    every_days: String(repeating?.every_days ?? 2),
  });
  const put = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((c) => ({ ...c, [k]: e.target.value }));
  const repeat = SAVED_AS[when];
  const repeats = repeat !== null;
  const choose = (next: When) => {
    setWhen(next);
    // Weekly begins with the day of the date picked, so that one press is enough.
    if (next === "WEEKLY") setWeekdays((c) => (c.length === 1 ? c : [new Date(`${DAY_RE.test(f.starts_on) ? f.starts_on : todayIst()}T00:00:00Z`).getUTCDay()]));
    // A job that repeats starts today or later.
    if (next !== "ONCE" && f.starts_on < todayIst()) setF((c) => ({ ...c, starts_on: todayIst() }));
  };
  const every = Number(f.every_days);
  // The day of the month a monthly job keeps; a short month shows its last day as the next one.
  const monthDay = Number((repeating?.repeat === "MONTHLY" && f.starts_on === repeating.next_day ? repeating.starts_on : f.starts_on).slice(8, 10));

  const givable = people.data?.people ?? [];
  const roleCounts = ROLES.filter((r) => user?.role === "ADMIN" || ACCOUNTANT_GIVES.includes(r.value))
    .map((r) => ({ ...r, n: givable.filter((p) => p.roles.includes(r.value)).length }))
    .filter((r) => r.n > 0);
  const receivers = givable.filter((p) => to.includes(p.id) || p.roles.some((r) => roles.includes(r))).length;

  const save = useMutation({
    mutationFn: async () => {
      const data: Record<string, unknown> = {
        note: f.note.trim(), order_no: f.order_no.trim() || null, client_name: f.client_name.trim() || null, area: f.area.trim() || null, remarks: f.remarks.trim() || null,
      };
      const how = { repeat, weekdays: repeat === "WEEKLY" ? weekdays : [], every_days: repeat === "CUSTOM" ? every : null, time: f.time };
      if (give) {
        const sent = await giveJob({ ...data, user_ids: to.filter((id) => givable.some((p) => p.id === id)), roles, day: f.starts_on, ...(repeats ? how : { remind_at: f.remind_at ? new Date(f.remind_at).toISOString() : null }) });
        return `Job given to ${sent.people} ${sent.people === 1 ? "person" : "people"}`;
      }
      if (repeats) {
        // The first day is left out when nothing about the days changed: for a month shorter than the 31st it shows that month's last day.
        const moved = !repeating || f.starts_on !== repeating.next_day || repeat !== repeating.repeat || how.every_days !== repeating.every_days;
        const body = { ...data, ...how, ...(moved ? { starts_on: f.starts_on } : {}) };
        await (repeating ? updateRepeating(repeating.id, body) : addRepeating(body));
        return repeating ? "Job saved" : "Repeating job added";
      }
      // Left out when unchanged, so an old reminder that has gone off does not block the edit.
      if (f.remind_at !== localInput(entry?.remind_at ?? null)) data.remind_at = f.remind_at ? new Date(f.remind_at).toISOString() : null;
      await (entry ? updateEntry(entry.id, data) : addEntry({ ...data, day: f.starts_on }));
      return entry ? "Job saved" : f.starts_on > todayIst() ? `Job added for ${shortDay(f.starts_on)}. It is under Coming Up until then` : "Job added to your day sheet";
    },
    onSuccess: (said) => {
      toast.success(said);
      onSaved();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save it")),
  });
  const ready =
    !!f.note.trim() && (!give || receivers > 0) && (repeat !== "WEEKLY" || (when === "DAYS" ? weekdays.length > 0 : weekdays.length === 1)) && (!!entry || DAY_RE.test(f.starts_on)) && (repeat !== "CUSTOM" || (Number.isInteger(every) && every >= 2 && every <= 365));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !save.isPending) save.mutate();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{give ? "Give a job" : from ? (repeating ? "Edit repeating job" : "Edit job") : "Add a job"}</DialogTitle>
          <DialogDescription>
            {give ? "It goes on the day sheet of everyone you pick, and each of them is told once." : entry ? "Change the job or its reminder." : repeats ? "It comes back on your day sheet, and you are reminded each time." : "It stays on your day sheet from its date until you complete it."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          {give && (
            <div className="grid gap-2">
              <div className="grid gap-1.5">
                <span className="text-sm font-medium">Everyone who is</span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Roles">
                  {roleCounts.map((r) => <Chip key={r.value} on={roles.includes(r.value)} onClick={() => setRoles((c) => flip(c, r.value))}>{r.label} ({r.n})</Chip>)}
                </div>
                <p className="text-xs text-muted-foreground">It goes to those who have the role now. Someone who joins it later does not get this job.</p>
              </div>
              <span className="text-sm font-medium">And these people</span>
              <PickList label="People" value={to} onChange={setTo} options={givable.map((p) => ({ id: p.id, name: p.name, detail: roleLabel(p.role) }))} empty={people.isLoading ? "Loading…" : people.error ? friendlyError(people.error, "Could not load the people") : "Nobody can be given a job here."} />
              {branch && <p className="text-xs text-muted-foreground">Only people who work in {branch.name} are listed. For the others, pick all branches at the top.</p>}
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="ds-note">Work details *</Label>
            <Textarea id="ds-note" value={f.note} onChange={put("note")} maxLength={2000} required autoFocus={!give} className="min-h-[70px]" placeholder="e.g. Call the store manager about the site visit" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5"><Label htmlFor="ds-order">Order No</Label><Input id="ds-order" placeholder="Not needed" value={f.order_no} onChange={put("order_no")} maxLength={60} /></div>
            <div className="grid gap-1.5"><Label htmlFor="ds-client">Client</Label><Input id="ds-client" value={f.client_name} onChange={put("client_name")} maxLength={200} /></div>
            <div className="grid gap-1.5"><Label htmlFor="ds-area">Area</Label><Input id="ds-area" value={f.area} onChange={put("area")} maxLength={200} /></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="ds-remarks">Remarks</Label><Input id="ds-remarks" value={f.remarks} onChange={put("remarks")} maxLength={1000} /></div>
          {!entry && (
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">When</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="When">
                {WHENS.filter((w) => !repeating || w.value !== "ONCE").map((w) => <Chip key={w.value} on={when === w.value} onClick={() => choose(w.value)}>{w.label}</Chip>)}
              </div>
            </div>
          )}
          {repeat === "WEEKLY" && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={when === "DAYS" ? "Days of the week" : "Day of the week"}>
              {WEEKDAYS.map(([n, short, full]) => <Chip key={n} on={weekdays.includes(n)} label={full} onClick={() => setWeekdays((c) => (when === "DAYS" ? flip(c, n) : [n]))}>{short}</Chip>)}
            </div>
          )}
          {repeat === "CUSTOM" && (
            <div className="grid gap-1.5">
              <Label htmlFor="ds-every">Days from one to the next *</Label>
              <Input id="ds-every" type="number" min={2} max={365} step={1} required value={f.every_days} onChange={put("every_days")} className="w-28" />
            </div>
          )}
          {!entry && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label htmlFor="ds-first">{repeating ? "Next date *" : repeats ? "First date *" : "Date *"}</Label><Input id="ds-first" type="date" required min={repeats || give ? todayIst() : undefined} max={shift(todayIst(), 365)} value={f.starts_on} onChange={put("starts_on")} /></div>
              {repeats && <div className="grid gap-1.5"><Label htmlFor="ds-time">Remind at *</Label><Input id="ds-time" type="time" required value={f.time} onChange={put("time")} /></div>}
            </div>
          )}
          {repeats ? (
            <p className="text-xs text-muted-foreground">
              {repeat === "DAILY" && "Every day except Sundays and public holidays. A day's job that is not completed stays on that day; the next day has a new one."}
              {repeat === "WEEKLY" && "Every week, even on a holiday."}
              {repeat === "MONTHLY" && DAY_RE.test(f.starts_on) && `On the ${ordinal(monthDay)} of every month, even on a holiday. A month without that date uses its last day.`}
              {repeat === "CUSTOM" && "Counted from the first date, even on a holiday."}
            </p>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="ds-remind">{give ? "Remind them on" : "Remind me on"}</Label>
              <Input id="ds-remind" type="datetime-local" value={f.remind_at} onChange={put("remind_at")} className="sm:w-64" />
              <p className="text-xs text-muted-foreground">A notification comes at this time if the job is not completed. Leave it blank for no reminder.</p>
            </div>
          )}
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />} {give ? (receivers ? `Give to ${receivers} ${receivers === 1 ? "Person" : "People"}` : "Give Job") : from ? "Save" : "Add Job"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
