import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, MapPin, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { entriesQuery } from "@/components/master-library/MasterListTab";
import { LOCALITY_LABELS, confirmLocations, masterKeys, type Locality } from "@/api/masterLibrary";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * Locations still to confirm (Approvals inbox, 2026-12-20): tick any number, pick BC or OBC, add a
 * district and state if known, and confirm them together instead of one dialog each.
 */
export function LocationReview({ onDone }: { onDone?: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery(entriesQuery("LOCATION"));
  const [q, setQ] = useState("");
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [locality, setLocality] = useState<Locality>("LOCAL");
  const [district, setDistrict] = useState("");
  const [state, setState] = useState("");

  const waiting = useMemo(
    () =>
      (data?.entries ?? [])
        .filter((e) => e.is_active && e.needs_confirmation)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data],
  );
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n
      ? waiting.filter((e) =>
          [e.name, e.district, e.state].some((v) => (v ?? "").toLowerCase().includes(n)),
        )
      : waiting;
  }, [waiting, q]);
  const allOn = rows.length > 0 && rows.every((r) => ticked.has(r.id));
  const flip = (id: number, on?: boolean) =>
    setTicked((s) => {
      const n = new Set(s);
      if (on ?? !n.has(id)) n.add(id);
      else n.delete(id);
      return n;
    });

  const confirm = useMutation({
    mutationFn: () =>
      confirmLocations({
        ids: [...ticked],
        locality,
        district: district.trim() || null,
        state: state.trim() || null,
      }),
    onSuccess: (r) => {
      toast.success(
        `${r.confirmed} location${r.confirmed === 1 ? "" : "s"} confirmed as ${LOCALITY_LABELS[locality]}`,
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

  return (
    <section
      className="surface-panel flex max-h-[calc(100dvh-5.5rem)] flex-col overflow-hidden p-0"
      aria-label="Locations to confirm"
    >
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <p className="mr-auto text-sm text-muted-foreground">
          {waiting.length} location{waiting.length === 1 ? "" : "s"} not confirmed. Tick the ones of
          one type, then confirm them together.
        </p>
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
              <th className="px-3 py-2 text-left font-medium">Location</th>
              <th className="px-3 py-2 text-left font-medium">District</th>
              <th className="px-3 py-2 text-left font-medium">State</th>
              <th className="px-3 py-2 text-right font-medium">Used on</th>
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
                  <td className="px-3 py-1.5 font-medium">{e.name}</td>
                  <td className="px-3 py-1.5 text-muted-foreground">{e.district || "—"}</td>
                  <td className="px-3 py-1.5 text-muted-foreground">{e.state || "—"}</td>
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
          className="inline-flex rounded-lg bg-muted p-1 text-sm"
          role="radiogroup"
          aria-label="Type"
        >
          {(["LOCAL", "NON_LOCAL"] as const).map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={locality === l}
              onClick={() => setLocality(l)}
              className={cn(
                "rounded-md px-3 py-1 font-medium",
                locality === l ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {LOCALITY_LABELS[l]}
            </button>
          ))}
        </div>
        <Input
          value={district}
          onChange={(e) => setDistrict(e.target.value)}
          placeholder="District (optional)"
          className="h-9 w-40"
          aria-label="District"
          maxLength={80}
        />
        <Input
          value={state}
          onChange={(e) => setState(e.target.value)}
          placeholder="State (optional)"
          className="h-9 w-40"
          aria-label="State"
          maxLength={80}
        />
        <Button
          className="ml-auto"
          onClick={() => confirm.mutate()}
          disabled={ticked.size === 0 || confirm.isPending}
        >
          {confirm.isPending ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Check className="mr-1 h-4 w-4" />
          )}
          Confirm {ticked.size || ""} as {LOCALITY_LABELS[locality]}
        </Button>
      </footer>
    </section>
  );
}
