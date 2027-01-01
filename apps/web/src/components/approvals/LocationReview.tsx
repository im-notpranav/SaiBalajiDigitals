import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, MapPin, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { entriesQuery } from "@/components/master-library/MasterListTab";
import { StoredNames } from "@/components/master-library/StoredNames";
import { StateSelect } from "@/components/master-library/StateSelect";
import { NameText } from "@/components/common/NameText";
import { useOpenBranches } from "@/api/branches";
import { LOCALITY_LABELS, confirmLocations, masterKeys, type Locality } from "@/api/masterLibrary";
import { friendlyError } from "@/lib/friendly-error";
import { useTableTools } from "@/components/common/TableTools";
import { cn } from "@/lib/utils";

/**
 * Locations still to confirm (Approvals inbox, 2026-12-20): tick any number, pick Base City or Out of Base City, give
 * the district and state, and confirm them together instead of one dialog each.
 */
export function LocationReview({ onDone }: { onDone?: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery(entriesQuery("LOCATION"));
  const [q, setQ] = useState("");
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [locality, setLocality] = useState<Locality>("LOCAL");
  const branches = useOpenBranches();
  const several = branches.length > 1;
  const [base, setBase] = useState<number | null>(null);
  const baseBranch = several && locality === "LOCAL" ? branches.find((b) => b.id === base) : undefined;
  /** What a tick means: Base City, of the place's own branch or of one picked here, or Out of Base City. */
  const plain = (l: Locality) => ({ key: l as string, l, id: null as number | null, label: LOCALITY_LABELS[l] });
  const choices = [
    plain("LOCAL"),
    ...(several ? branches.map((b) => ({ key: `b${b.id}`, l: "LOCAL" as const, id: b.id, label: `Base City of ${b.name}` })) : []),
    plain("NON_LOCAL"),
  ];
  const chosen = baseBranch ? `Base City of ${baseBranch.name}` : LOCALITY_LABELS[locality];
  const [district, setDistrict] = useState("");
  const [state, setState] = useState("");

  const waiting = useMemo(
    () =>
      (data?.entries ?? [])
        .filter((e) => e.is_active && e.needs_confirmation)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data],
  );
  const searched = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n
      ? waiting.filter((e) =>
          [e.name, e.district, e.state].some((v) => (v ?? "").toLowerCase().includes(n)),
        )
      : waiting;
  }, [waiting, q]);
  const t = useTableTools(searched, { Location: (e) => e.name, "Used on": { number: (e) => e.usage }, District: (e) => e.district ?? "", State: (e) => e.state ?? "" });
  const rows = t.rows;
  const allOn = rows.length > 0 && rows.every((r) => ticked.has(r.id));
  const flip = (id: number, on?: boolean) =>
    setTicked((s) => {
      const n = new Set(s);
      if (on ?? !n.has(id)) n.add(id);
      else n.delete(id);
      return n;
    });

  /** Every location needs a district and a state, typed here or already its own. */
  const picked = waiting.filter((e) => ticked.has(e.id));
  const needDistrict = !district.trim() && picked.some((e) => !e.district);
  const needState = !state.trim() && picked.some((e) => !e.state);

  const confirm = useMutation({
    mutationFn: () =>
      confirmLocations({
        ids: [...ticked],
        locality,
        // Only a branch picked by hand: otherwise a branch's own city goes to that branch by itself.
        ...(baseBranch ? { base_branch_id: baseBranch.id } : {}),
        district: district.trim() || null,
        state: state.trim() || null,
      }),
    onSuccess: (r) => {
      toast.success(
        `${r.confirmed} location${r.confirmed === 1 ? "" : "s"} confirmed as ${chosen}`,
      );
      setTicked(new Set());
      void qc.invalidateQueries({ queryKey: masterKeys.all });
      void qc.invalidateQueries({ queryKey: ["masters"] });
      onDone?.();
    },
    onError: (e) => toast.error("Not confirmed", { description: friendlyError(e) }),
  });

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!waiting.length) {
    return (
      <EmptyState
        icon={MapPin}
        title="All locations confirmed"
        description="New locations from requests and imports show here."
      />
    );
  }

  const last = picked[picked.length - 1];
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
    <StoredNames kind="LOCATION" name={last?.name ?? ""} exceptId={last?.id} entries={data?.entries.filter((e) => !e.needs_confirmation)} className="surface-panel p-3" />
    <section
      className="surface-panel flex max-h-[calc(100dvh-5.5rem)] flex-col overflow-hidden p-0"
      aria-label="Locations to confirm"
    >
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <p className="mr-auto text-sm text-muted-foreground">
          {waiting.length} location{waiting.length === 1 ? "" : "s"} not confirmed. Tick the ones of
          one type, then confirm them together.
        </p>
        {t.clearFilters}
        <div className="relative w-full sm:w-60">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, district or state"
            className="h-9 pl-8"
            aria-label="Search locations"
          />
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground shadow-[0_1px_0_var(--border)]">
            <tr>
              <th className="w-10 px-3 py-2 text-left">
                <Checkbox
                  checked={allOn}
                  onCheckedChange={(v) => setTicked(v ? new Set(rows.map((r) => r.id)) : new Set())}
                  aria-label="Tick every location shown"
                />
              </th>
              <th className="px-3 py-2 text-left font-medium">Location{t.filter("Location")}</th>
              <th className="px-3 py-2 text-left font-medium">District{t.filter("District")}</th>
              <th className="px-3 py-2 text-left font-medium">State{t.filter("State")}</th>
              <th className="px-3 py-2 text-right font-medium">Used on{t.filter("Used on")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const on = ticked.has(e.id);
              return (
                <tr
                  key={e.id}
                  className={cn(
                    "cursor-pointer border-b last:border-0 hover:bg-muted/40",
                    on && "bg-primary/5",
                  )}
                  onClick={() => flip(e.id)}
                >
                  <td className="px-3 py-1.5" onClick={(ev) => ev.stopPropagation()}>
                    <Checkbox
                      checked={on}
                      onCheckedChange={(v) => flip(e.id, !!v)}
                      aria-label={`Tick ${e.name}`}
                    />
                  </td>
                  <td className="px-3 py-1.5 font-medium"><NameText>{e.name}</NameText></td>
                  <td className="px-3 py-1.5 text-muted-foreground">{e.district || "—"}</td>
                  <td className="px-3 py-1.5 text-muted-foreground">{e.state ? <span className="as-typed">{e.state}</span> : "—"}</td>
                  <td className="px-3 py-1.5 text-right text-xs tabular-nums text-muted-foreground">
                    {e.usage || "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t bg-card px-4 py-3 shadow-[0_-4px_12px_-6px_rgb(0_0_0/0.15)]">
        <div
          className="inline-flex flex-wrap rounded-lg bg-muted p-1 text-sm"
          role="radiogroup"
          aria-label="Type"
        >
          {choices.map((c) => (
            <button
              key={c.key}
              type="button"
              role="radio"
              aria-checked={chosen === c.label}
              onClick={() => {
                setLocality(c.l);
                setBase(c.id);
              }}
              className={cn(
                "rounded-md px-3 py-1 font-medium",
                chosen === c.label ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
        <Input
          value={district}
          onChange={(e) => setDistrict(e.target.value)}
          placeholder="District *"
          aria-invalid={needDistrict}
          className="h-9 w-40"
          aria-label="District"
          maxLength={80}
        />
        <StateSelect value={state} onChange={setState} aria-invalid={needState} className="h-9 w-44" />
        {(needDistrict || needState) && (
          <p className="text-xs text-muted-foreground">
            Enter the {[needDistrict && "district", needState && "state"].filter(Boolean).join(" and ")}.
          </p>
        )}
        <Button
          className="ml-auto"
          onClick={() => confirm.mutate()}
          disabled={ticked.size === 0 || needDistrict || needState || confirm.isPending}
        >
          {confirm.isPending ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Check className="mr-1 h-4 w-4" />
          )}
          Confirm {ticked.size || ""} as {chosen}
        </Button>
      </footer>
    </section>
    </div>
  );
}
