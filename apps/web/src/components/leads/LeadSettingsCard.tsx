import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchLeadSettings, saveLeadSettings, type LeadLimits } from "@/api/leads";
import { friendlyError } from "@/lib/friendly-error";

const KEY = ["lead-settings"] as const;
const LIMITS: { key: keyof LeadLimits; label: string; unit: string; max: number }[] = [
  { key: "assign_hours", label: "Assign to a CSM", unit: "hours", max: 720 },
  { key: "follow_up_hours", label: "First follow-up", unit: "hours", max: 720 },
  { key: "proposal_days", label: "Quotation or Recce", unit: "days", max: 365 },
  { key: "order_days", label: "Order", unit: "days", max: 365 },
];

/** Settings: how long a lead may wait at each step, and the "Lead from" list. */
export function LeadSettingsCard() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: fetchLeadSettings });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [name, setName] = useState("");
  const save = useMutation({
    mutationFn: saveLeadSettings,
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      qc.invalidateQueries({ queryKey: ["lead-options"] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast.success("Lead settings saved");
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const shown = (k: keyof LeadLimits) => draft?.[k] ?? (data ? String(data.limits[k]) : "");
  const limits = Object.fromEntries(LIMITS.map((l) => [l.key, Number(shown(l.key))])) as unknown as LeadLimits;
  const valid = LIMITS.every((l) => /^\d+$/.test(shown(l.key)) && limits[l.key] >= 1 && limits[l.key] <= l.max);
  const changed = !!data && LIMITS.some((l) => limits[l.key] !== data.limits[l.key]);
  const sources = data?.sources ?? [];
  const already = sources.some((s) => s.toLowerCase() === name.trim().toLowerCase());
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && !already) save.mutate({ sources: [...sources, name.trim()] }, { onSuccess: () => setName("") });
  };
  return (
    <div className="surface-panel p-4 lg:col-span-2">
      <h3 className="mb-1 text-sm font-semibold">Leads</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        The longest a lead may wait at each step, in clock time with nights and Sundays counted. A lead past a limit shows red, and its CSM and the Operations Head are alerted.
      </p>
      {error && <p className="mb-3 text-xs text-destructive">{friendlyError(error)}</p>}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && changed) save.mutate({ limits }, { onSuccess: () => setDraft(null) });
        }}
      >
        {LIMITS.map((l) => (
          <div key={l.key} className="grid gap-1.5">
            <Label htmlFor={`lead-${l.key}`}>
              {l.label} ({l.unit})
            </Label>
            <Input id={`lead-${l.key}`} inputMode="numeric" className="w-28 font-mono" value={shown(l.key)} disabled={!data} onChange={(e) => setDraft({ ...draft, [l.key]: e.target.value.trim() })} />
          </div>
        ))}
        <Button type="submit" className="rounded-xl" disabled={!valid || !changed || save.isPending}>
          Save
        </Button>
      </form>
      {data && !valid && <p className="mt-2 text-xs text-destructive">Use whole numbers: 1 to 720 hours, 1 to 365 days.</p>}

      <h4 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Lead from</h4>
      <ul className="mb-3 flex flex-wrap gap-1.5">
        {sources.map((s) => (
          <li key={s} className="inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pl-3 pr-1 text-xs font-medium">
            {s}
            <button
              type="button"
              aria-label={`Remove ${s}`}
              disabled={sources.length === 1 || save.isPending}
              onClick={() => save.mutate({ sources: sources.filter((x) => x !== s) })}
              className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-wrap gap-2">
        <Input className="w-56" value={name} maxLength={60} placeholder="New source" aria-label="New source" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="outline" disabled={!name.trim() || already || save.isPending}>
          <Plus className="mr-1.5 h-4 w-4" /> Add
        </Button>
      </form>
      {already && name.trim() && <p className="mt-1 text-xs text-destructive">Already on the list.</p>}
      <p className="mt-2 text-xs text-muted-foreground">Taking a source off the list does not change the leads that have it.</p>
    </div>
  );
}
