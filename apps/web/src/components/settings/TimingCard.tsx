import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { fetchTiming, savePersonTiming, saveTiming, type AttendanceTiming, type RoleTiming, type ShiftTimes, type TimingKind } from "@/api/attendance";
import { fetchUsers } from "@/api/users";
import { clockOf } from "@/components/attendance/Permission";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import type { UserRole } from "@sb-oms/shared-types";

const KEY = ["attendance", "timing"] as const;
const KINDS: [TimingKind, string][] = [["CSM", "CSM"], ["ACCOUNTS", "Accountant"], ["OFFICE", "Other office and production roles"], ["FIELD", "Field staff"]];
const dateOf = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const said = (t: ShiftTimes | null) => (t ? `${clockOf(t.in)} to ${clockOf(t.out)}` : "The timing of their role");

/** A time in and a time out, side by side. */
function Times({ name, value, onChange, disabled }: { name: string; value: ShiftTimes; onChange: (v: ShiftTimes) => void; disabled?: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <Input type="time" required aria-label={`${name}: day begins`} className="w-32" disabled={disabled} value={value.in} onChange={(e) => onChange({ ...value, in: e.target.value })} />
      <span className="text-sm text-muted-foreground">to</span>
      <Input type="time" required aria-label={`${name}: day ends`} className="w-32" disabled={disabled} value={value.out} onChange={(e) => onChange({ ...value, out: e.target.value })} />
    </span>
  );
}

/** Settings: when the day of each role begins and ends, and of the people with a timing of their own (owner, 2027-01-02). */
export function TimingCard() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: fetchTiming });
  const users = useQuery({ queryKey: ["users"], queryFn: fetchUsers });
  const [draft, setDraft] = useState<RoleTiming | null>(null);
  const [who, setWho] = useState("");
  const [own, setOwn] = useState<ShiftTimes>({ in: "", out: "" });
  const [ownFrom, setOwnFrom] = useState("");
  const done = (r: AttendanceTiming, said: string) => {
    qc.setQueryData(KEY, r);
    void qc.invalidateQueries({ queryKey: ["attendance"] });
    void qc.invalidateQueries({ queryKey: ["users"] });
    toast.success(said);
  };
  const onError = (e: unknown) => toast.error("Not saved", { description: friendlyError(e) });
  const save = useMutation({ mutationFn: saveTiming, onSuccess: (r) => { setDraft(null); done(r, "Timing saved"); }, onError });
  const person = useMutation({
    mutationFn: (v: { id: number; timing: ShiftTimes | null }) => savePersonTiming(v.id, v.timing, ownFrom || data!.today),
    onSuccess: (r, v) => { setWho(""); setOwn({ in: "", out: "" }); setOwnFrom(""); done(r, v.timing ? "Own timing saved" : "Back to the timing of the role"); },
    onError,
  });
  const shown = draft ?? (data && { ...data.now, from: data.today });
  const staff = new Map((users.data?.users ?? []).filter((u) => u.is_active).map((u) => [String(u.id), u]));
  return (
    <div className="surface-panel grid gap-4 p-4">
      <div>
        <h3 className="mb-1 text-sm font-semibold">Attendance timing</h3>
        <p className="text-xs text-muted-foreground">One minute after the day begins is late. For field staff a late start is only shown, and their hours decide. Days before the date you pick stay as they were counted.</p>
      </div>
      {error && <p className="text-xs text-destructive">{friendlyError(error)}</p>}
      {shown && data && (
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (draft && !save.isPending) save.mutate(draft); }}>
          {KINDS.map(([kind, label]) => (
            <div key={kind} className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{label}</span>
              <Times name={label} value={shown[kind]} disabled={save.isPending} onChange={(v) => setDraft({ ...shown, [kind]: v })} />
            </div>
          ))}
          <div className="flex flex-wrap items-end justify-between gap-3 border-t pt-3">
            <label className="grid gap-1 text-xs font-medium">Counts from<Input type="date" required min={data.first} className="w-44" value={shown.from} onChange={(e) => e.target.value && setDraft({ ...shown, from: e.target.value })} /></label>
            <Button type="submit" className="rounded-xl" disabled={!draft || save.isPending}>Save</Button>
          </div>
          {data.coming.map((t) => <p key={t.from} className="text-xs text-orange-700 dark:text-orange-400">From {dateOf(t.from)}: {KINDS.map(([k, label]) => `${label} ${clockOf(t[k].in)} to ${clockOf(t[k].out)}`).join(", ")}. Saving an earlier change replaces this.</p>)}
        </form>
      )}
      {data && (
        <section aria-labelledby="own-timing" className="grid gap-3 border-t pt-4">
          <div>
            <h4 id="own-timing" className="text-sm font-semibold">People with their own timing</h4>
            <p className="text-xs text-muted-foreground">It wins over the one of their role from the date you pick. The days before it keep the timing they had, and a month whose payroll is approved cannot change.</p>
          </div>
          {data.people.length > 0 && (
            <ul className="divide-y text-sm">
              {data.people.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="min-w-0 flex-1 basis-40"><strong>{p.name}</strong> <span className="text-xs text-muted-foreground">{roleLabel(p.role as UserRole)}</span></span>
                  <span>
                    <span className="tabular-nums">{p.now ? `${said(p.now)}, since ${dateOf(p.since!)}` : said(null)}</span>
                    {p.coming.map((c) => <span key={c.from} className="block text-xs text-orange-700 dark:text-orange-400">From {dateOf(c.from)}: {said(c.timing)}</span>)}
                  </span>
                  <Button size="sm" variant="outline" disabled={person.isPending} aria-label={`Change the own timing of ${p.name}`} onClick={() => { setWho(String(p.id)); setOwn(p.now ?? { in: "", out: "" }); }}>Change</Button>
                </li>
              ))}
            </ul>
          )}
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (who && own.in && own.out && !person.isPending) person.mutate({ id: Number(who), timing: own }); }}>
            <Combobox value={who} onChange={setWho} options={[...staff.keys()]} labelOf={(id) => staff.get(id)?.name ?? ""} listOnly placeholder="Pick a person" emptyText="No one by that name" className="h-10 w-full sm:w-56" />
            <Times name="Own timing" value={own} onChange={setOwn} />
            <label className="grid gap-1 text-xs font-medium">Counts from<Input type="date" required min={data.first} className="w-44" value={ownFrom || data.today} onChange={(e) => setOwnFrom(e.target.value)} /></label>
            <Button type="submit" variant="outline" disabled={!who || !own.in || !own.out || person.isPending}>Save own timing</Button>
            {data.people.some((p) => String(p.id) === who) && <Button type="button" variant="outline" disabled={person.isPending} onClick={() => person.mutate({ id: Number(who), timing: null })}>Use the role's timing</Button>}
            {data.people.some((p) => String(p.id) === who && p.coming.length > 0) && <p className="w-full text-xs text-orange-700 dark:text-orange-400">Saving an earlier change replaces the one that is planned.</p>}
          </form>
        </section>
      )}
    </div>
  );
}
