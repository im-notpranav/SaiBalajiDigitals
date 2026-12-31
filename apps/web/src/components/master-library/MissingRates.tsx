import { NameText } from "@/components/common/NameText";
import { SumInput } from "@/components/ui/sum-input";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { fetchMissingRates, masterKeys, updateMasterEntry, type MasterEntry, type MissingRate } from "@/api/masterLibrary";
import { setCost } from "@/api/registers";
import { EmptyState, ErrorState } from "@/components/layout/PageStates";
import { isRate, today, unit, useCostRefresh } from "@/components/reports/CostDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { friendlyError } from "@/lib/friendly-error";
import { SearchBox } from "./shared";
import { usageText } from "./names";

const TEXT: Record<MissingRate, { title: string; hint: string; box: string; done: string }> = {
  standard: {
    title: "Line items without a minimum rate",
    hint: "A CSM's rate for these never waits for approval. Type 1 for one that has no fixed rate.",
    box: "Minimum rate",
    done: "Every line item has a minimum rate",
  },
  production: {
    title: "Line items without a production cost",
    hint: "Until a cost is typed, Profit & Loss uses the minimum rate as the cost. Type 0 if it costs nothing to make.",
    box: "Production cost",
    done: "Every line item has a production cost",
  },
};

/** The active line items without a rate, each with its box to type it in: the Super Admin's alone (owner, 2026-12-29). */
export function MissingRates({ which, onClose }: { which: MissingRate; onClose: () => void }) {
  const [q, setQ] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const { data, error, refetch } = useQuery({ queryKey: masterKeys.missing(which), queryFn: () => fetchMissingRates(which), gcTime: 0 });
  const text = TEXT[which];
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  const search = q.trim().toLowerCase();
  // The most used first: those are the ones that matter.
  const rows = (data?.entries ?? []).filter((e) => e.name.toLowerCase().includes(search)).sort((a, b) => b.usage - a.usage || a.name.localeCompare(b.name));
  /** After a save the row leaves, so the next box takes the focus. */
  const next = (id: number) => {
    const boxes = [...(list.current?.querySelectorAll<HTMLInputElement>("input") ?? [])];
    boxes[boxes.findIndex((b) => b.dataset.id === String(id)) + 1]?.focus();
  };
  return (
    <div className="grid gap-3">
      <div className="surface-panel flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{text.title}{data ? ` (${data.entries.length})` : ""}</h2>
          <p className="text-sm text-muted-foreground">{text.hint}</p>
        </div>
        <Button variant="outline" className="rounded-xl" onClick={onClose}>Show all line items</Button>
      </div>
      {!data ? (
        <Skeleton className="h-40 rounded-2xl" aria-label="Loading line items" />
      ) : data.entries.length === 0 ? (
        <EmptyState icon={CheckCircle2} title={text.done} />
      ) : (
        <>
          <SearchBox value={q} onChange={setQ} placeholder="Search line items" />
          {rows.length === 0 && <p className="px-1 text-sm text-muted-foreground">No line item matches "{q.trim()}".</p>}
          <ul ref={list} className="surface-panel divide-y overflow-hidden">
            {rows.map((e) => <RateRow key={e.id} entry={e} which={which} label={text.box} onSaved={() => next(e.id)} />)}
          </ul>
        </>
      )}
    </div>
  );
}

function RateRow({ entry, which, label, onSaved }: { entry: MasterEntry; which: MissingRate; label: string; onSaved: () => void }) {
  const qc = useQueryClient();
  const refreshCosts = useCostRefresh();
  const [rate, setRate] = useState("");
  // The minimum rate cannot be 0; a cost can.
  const ok = isRate(rate) && (which === "production" || Number(rate) > 0);
  const save = useMutation({
    mutationFn: async () => {
      if (which === "standard") await updateMasterEntry("MEDIA", entry.id, { standard_rate: Number(rate) });
      else await setCost(entry.id, { rate: Number(rate), from: today() });
    },
    onSuccess: () => {
      toast.success(`${label} of ${entry.name} saved`);
      onSaved();
      qc.setQueryData<{ entries: MasterEntry[] }>(masterKeys.missing(which), (old) => old && { entries: old.entries.filter((e) => e.id !== entry.id) });
      void qc.invalidateQueries({ queryKey: masterKeys.entries("MEDIA") });
      void qc.invalidateQueries({ queryKey: ["rate-standards"] });
      void refreshCosts();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <li>
      <form
        className="flex flex-wrap items-center gap-2 px-3 py-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !save.isPending) save.mutate();
        }}
      >
        <div className="min-w-0 flex-1 basis-48">
          <p className="break-words font-medium"><NameText>{entry.name}</NameText></p>
          <p className="text-xs text-muted-foreground">{usageText("MEDIA", entry)}</p>
        </div>
        <span className="text-xs text-muted-foreground">₹ per {unit(!!entry.per_piece)}</span>
        <SumInput
          data-id={entry.id}
          aria-label={`${label} of ${entry.name}, in rupees per ${unit(!!entry.per_piece)}`}
          value={rate}
          onValue={setRate}
          className="h-9 w-28 text-right tabular-nums"
        />
        <Button type="submit" size="sm" disabled={!ok || save.isPending}>
          {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save
        </Button>
      </form>
    </li>
  );
}
