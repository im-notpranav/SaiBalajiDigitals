import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { fetchSlabs, saveSlabs, type Slab } from "@/api/csmTargets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";

const KEY = ["csm-slabs"] as const;
type Draft = { upto: string; percent: string };
const toDraft = (s: Slab[]): Draft[] => s.map((x) => ({ upto: x.upto === null ? "" : String(x.upto), percent: String(x.percent) }));

/** What is wrong with the slabs as typed, or nothing. The last one has no upper limit. */
function problem(rows: Draft[]): string | null {
  let from = 0;
  for (const [i, r] of rows.entries()) {
    const p = Number(r.percent);
    if (r.percent === "" || !(p >= 0 && p <= 100)) return "Type a rate from 0 to 100 for every slab.";
    if (i === rows.length - 1) break;
    if (!(Number(r.upto) > from)) return "Each amount must be higher than the one before it.";
    from = Number(r.upto);
  }
  return null;
}
/** The incentive on this much above the target, each part at its own slab's rate. */
const on = (excess: number, rows: Draft[]) => {
  let from = 0, sum = 0;
  rows.forEach((r, i) => {
    const to = i === rows.length - 1 ? Infinity : Number(r.upto);
    sum += Math.max(0, Math.min(excess, to) - from) * Number(r.percent) / 100;
    from = to;
  });
  return Math.round(sum * 100) / 100;
};

/** Settings: the incentive on what a CSM bills above their target (owner, 2026-12-30). */
export function IncentiveSlabsCard() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: fetchSlabs });
  const [draft, setDraft] = useState<Draft[] | null>(null);
  const rows = draft ?? (data ? toDraft(data.slabs) : []);
  const bad = data ? problem(rows) : null;
  const put = (i: number, next: Partial<Draft>) => setDraft(rows.map((r, n) => (n === i ? { ...r, ...next } : r)));
  const save = useMutation({
    mutationFn: () => saveSlabs(rows.map((r, i) => ({ upto: i === rows.length - 1 ? null : Number(r.upto), percent: Number(r.percent) }))),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      void qc.invalidateQueries({ queryKey: ["csm-targets"] });
      setDraft(null);
      toast.success("Incentive slabs saved");
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">CSM incentive slabs</h3>
      <p className="mb-4 text-xs text-muted-foreground">Paid on what a CSM bills above the target. Each part of it earns its own slab's rate. Months already decided keep their amount.</p>
      {error && <p className="mb-3 text-xs text-destructive">{friendlyError(error)}</p>}
      <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (draft && !bad && !save.isPending) save.mutate(); }}>
        {rows.map((r, i) => {
          const last = i === rows.length - 1;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              {last ? <span className="w-44">{i ? "Everything above that" : "Everything above target"}</span> : (
                <label className="flex w-44 items-center gap-2">Up to ₹<Input inputMode="decimal" className="font-mono" aria-label={`Slab ${i + 1}, up to`} value={r.upto} onChange={(e) => put(i, { upto: e.target.value.replace(/[^\d.]/g, "") })} /></label>
              )}
              <label className="flex items-center gap-2"><Input inputMode="decimal" className="w-20 font-mono" aria-label={`Slab ${i + 1}, rate`} value={r.percent} onChange={(e) => put(i, { percent: e.target.value.replace(/[^\d.]/g, "") })} />%</label>
              {!last && <Button type="button" size="icon" variant="ghost" aria-label={`Remove slab ${i + 1}`} onClick={() => setDraft(rows.filter((_, n) => n !== i))}><Trash2 aria-hidden /></Button>}
            </div>
          );
        })}
        {bad && draft && <p role="alert" className="text-xs text-destructive">{bad}</p>}
        {data && !bad && <p className="text-xs text-muted-foreground">₹10,00,000 above the target earns {inr(on(1_000_000, rows))}.</p>}
        <div className="mt-1 flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={!data} onClick={() => setDraft([...rows.slice(0, -1), { upto: "", percent: rows.at(-1)!.percent }, rows.at(-1)!])}><Plus aria-hidden /> Add slab</Button>
          <Button type="submit" disabled={!draft || !!bad || save.isPending}>Save</Button>
          {draft && <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Undo</Button>}
        </div>
      </form>
    </div>
  );
}
