import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Loader2,
  RotateCcw,
  Tags,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import {
  approveWaitingCard,
  fetchLiveChanges,
  fetchWaitingCards,
  rejectWaitingCard,
  undoLiveChange,
  type LiveChange,
  type WaitingCard,
} from "@/api/rateCards";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

export const waitingCardsKey = ["rate-cards-waiting"] as const;

/** Everything waiting, one item per client card. Shared by the tab count and the list. */
export function useWaitingCards(enabled = true) {
  return useQuery({
    queryKey: waitingCardsKey,
    queryFn: fetchWaitingCards,
    refetchInterval: 60_000,
    enabled,
  });
}

const pctOf = (rate: number, current: number | null) =>
  current ? Math.round(((rate - current) / current) * 1000) / 10 : null;

function Change({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="text-xs text-muted-foreground">new</span>;
  if (Math.abs(pct) < 0.05) return <span className="text-xs text-muted-foreground">same</span>;
  const up = pct > 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums",
        up ? "text-emerald-600 dark:text-emerald-400" : "text-orange-600 dark:text-orange-400",
      )}
    >
      {up ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
      {up ? "+" : ""}
      {pct}%
    </span>
  );
}

const byNames = (c: WaitingCard) => c.by.map((b) => b.name).join(", ");

/**
 * Rate cards waiting (owner, 2026-12-20): one item per client. The admin picks a client on the
 * left and sees the whole card on the right: each rate next to the rate in force, ticked to
 * approve, with the figure editable. Approve and Reject stay pinned at the bottom while the
 * list scrolls. A CSM sees their own cards waiting, without the buttons.
 */
export function WaitingCards({
  isAdmin,
  client,
  onPick,
  onDone,
}: {
  isAdmin: boolean;
  client: string;
  onPick: (name: string) => void;
  onDone: () => void;
}) {
  const { data, isLoading, error, refetch } = useWaitingCards();
  const cards = useMemo(() => data?.cards ?? [], [data]);
  const selected =
    cards.find((c) => c.client.name.toLowerCase() === client.trim().toLowerCase()) ??
    cards[0] ??
    null;

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!cards.length) {
    return (
      <EmptyState
        icon={Tags}
        title="No rate card waiting"
        description={
          isAdmin
            ? "New client cards and uploaded cards show here, one per client."
            : "Cards you make for a new client wait here until the admin approves them."
        }
      />
    );
  }
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[240px_minmax(0,1fr)]">
      {/* A row of chips on narrow screens; a list beside the card on wide ones. */}
      <ul
        className="flex gap-2 overflow-x-auto pb-1 xl:surface-panel xl:sticky xl:top-4 xl:block xl:max-h-[75vh] xl:divide-y xl:overflow-y-auto xl:p-0 xl:pb-0"
        aria-label="Clients waiting"
      >
        {cards.map((c) => {
          const on = selected?.client.id === c.client.id;
          return (
            <li key={c.client.id} className="shrink-0 xl:shrink">
              <button
                type="button"
                onClick={() => onPick(c.client.name)}
                className={cn(
                  "w-56 rounded-lg border bg-card px-3 py-2.5 text-left text-sm hover:bg-muted/60 xl:w-full xl:rounded-none xl:border-0",
                  on && "border-primary bg-primary/10",
                )}
                aria-current={on}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">
                    {c.client.short_name || c.client.name}
                  </span>
                  <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                    {c.rates.length}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {c.replaces_live ? "Replaces live card" : "New card"} · {byNames(c) || "CSM"} ·{" "}
                  {formatDistanceToNowStrict(new Date(c.since), { addSuffix: true })}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {selected && (
        <CardReview key={selected.client.id} card={selected} isAdmin={isAdmin} onDone={onDone} />
      )}
    </div>
  );
}

function CardReview({
  card,
  isAdmin,
  onDone,
}: {
  card: WaitingCard;
  isAdmin: boolean;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [ticked, setTicked] = useState<Set<number>>(() => new Set(card.rates.map((r) => r.id)));
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  // Opening a card brings all of it, buttons included, into view.
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    // Only the window: scrollIntoView would also shift the layout's clipped containers.
    const r = box.current?.getBoundingClientRect();
    if (r && r.bottom > window.innerHeight) {
      window.scrollBy({
        top: Math.min(r.bottom - window.innerHeight + 16, r.top - 16),
        behavior: "smooth",
      });
    }
  }, []);
  // A refetch that brings new rates for this client resets the ticks to "all".
  const ids = card.rates.map((r) => r.id).join(",");
  useEffect(() => {
    setTicked(new Set(ids.split(",").map(Number)));
  }, [ids]);

  const changed = card.rates.filter((r) => edits[r.id] != null && Number(edits[r.id]) !== r.rate);
  const bad = changed.some((r) => ticked.has(r.id) && !(Number(edits[r.id]) > 0));
  const after = () => {
    qc.invalidateQueries({ queryKey: waitingCardsKey });
    onDone();
  };
  const approve = useMutation({
    mutationFn: () =>
      approveWaitingCard(card.client.id, {
        leave_out: card.rates.filter((r) => !ticked.has(r.id)).map((r) => r.id),
        rates: changed
          .filter((r) => ticked.has(r.id))
          .map((r) => ({ id: r.id, rate: Number(edits[r.id]) })),
        note: note.trim() || null,
      }),
    onSuccess: (r) => {
      toast.success(`${card.client.name}: card approved`, {
        description: `${r.approved} rate${r.approved === 1 ? "" : "s"} live${r.left_out ? `, ${r.left_out} left out` : ""}. ${byNames(card) || "The CSM"} has been told.`,
      });
      after();
    },
    onError: (e) => toast.error("Not approved", { description: friendlyError(e) }),
  });
  const allOn = ticked.size === card.rates.length;

  return (
    <section
      ref={box}
      // As tall as the window at most: the table scrolls inside, so Approve and Reject
      // at the bottom never leave the screen (the page itself does not scroll here).
      className="surface-panel flex max-h-[calc(100dvh-5.5rem)] scroll-mt-4 flex-col overflow-hidden p-0"
      aria-label={`${card.client.name} rate card`}
    >
      <header className="border-b px-4 py-3">
        <p className="text-base font-semibold">{card.client.name}</p>
        <p className="text-xs text-muted-foreground">
          {card.replaces_live
            ? card.is_upload
              ? "A whole new card. Approving replaces the client's live card; the old rates stay as history."
              : "Rates for a client whose card is live."
            : "The client's first rate card. Once approved, the CSM's later changes go live at once."}{" "}
          CSM: {card.client.csm?.name ?? "house client"}. Sent by {byNames(card) || "a CSM"}.
        </p>
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground shadow-[0_1px_0_var(--border)]">
            <tr>
              {isAdmin && (
                <th className="w-10 px-3 py-2 text-left">
                  <Checkbox
                    checked={allOn}
                    onCheckedChange={(v) =>
                      setTicked(v ? new Set(card.rates.map((r) => r.id)) : new Set())
                    }
                    aria-label="Tick every rate"
                  />
                </th>
              )}
              <th className="px-3 py-2 text-left font-medium">Line item</th>
              <th className="px-3 py-2 text-right font-medium">Now</th>
              <th className="px-3 py-2 text-right font-medium">New (₹/sft)</th>
              <th className="px-3 py-2 text-left font-medium">Change</th>
              <th className="px-3 py-2 text-left font-medium">From</th>
            </tr>
          </thead>
          <tbody>
            {card.rates.map((r) => {
              const on = ticked.has(r.id);
              const shown = edits[r.id] ?? String(r.rate);
              return (
                <tr key={r.id} className={cn("border-b last:border-0", !on && "opacity-50")}>
                  {isAdmin && (
                    <td className="px-3 py-1.5">
                      <Checkbox
                        checked={on}
                        onCheckedChange={(v) =>
                          setTicked((s) => {
                            const n = new Set(s);
                            if (v) n.add(r.id);
                            else n.delete(r.id);
                            return n;
                          })
                        }
                        aria-label={`Approve ${r.media}`}
                      />
                    </td>
                  )}
                  <td className="px-3 py-1.5">
                    <div className="font-medium">{r.media}</div>
                    {r.note && (
                      <div
                        className="max-w-[260px] truncate text-[11px] text-muted-foreground"
                        title={r.note}
                      >
                        {r.note}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                    {r.current != null ? inr(r.current) : "—"}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {isAdmin ? (
                      <Input
                        value={shown}
                        onChange={(e) =>
                          setEdits((s) => ({ ...s, [r.id]: e.target.value.replace(/[^\d.]/g, "") }))
                        }
                        inputMode="decimal"
                        disabled={!on}
                        className={cn(
                          "ml-auto h-8 w-28 text-right tabular-nums",
                          Number(shown) !== r.rate && "border-primary",
                        )}
                        aria-label={`${r.media} rate`}
                      />
                    ) : (
                      <span className="font-semibold tabular-nums">{inr(r.rate)}</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <Change pct={pctOf(Number(shown) || r.rate, r.current)} />
                  </td>
                  <td className="px-3 py-1.5 text-xs tabular-nums text-muted-foreground">
                    {format(new Date(r.effective_from), "dd MMM yy")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {card.dropped.length > 0 && (
          <div className="border-t bg-orange-500/5 px-4 py-3 text-sm">
            <p className="font-medium text-orange-700 dark:text-orange-300">
              Not on the new card: these live rates stop once it is approved
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {card.dropped.map((d) => `${d.media} ${inr(d.rate)}`).join(" · ")}
            </p>
          </div>
        )}
      </div>

      {isAdmin && (
        <footer className="flex flex-wrap items-center gap-2 border-t bg-card px-4 py-3 shadow-[0_-4px_12px_-6px_rgb(0_0_0/0.15)]">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Note to the CSM (optional)"
            className="h-9 min-w-[180px] flex-1"
            aria-label="Note to the CSM"
          />
          <Button variant="outline" onClick={() => setRejecting(true)} disabled={approve.isPending}>
            <X className="mr-1 h-4 w-4" /> Reject card
          </Button>
          <Button
            onClick={() =>
              bad ? toast.error("Every changed rate must be more than zero.") : approve.mutate()
            }
            disabled={approve.isPending || ticked.size === 0}
          >
            {approve.isPending ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <Check className="mr-1 h-4 w-4" />
            )}
            Approve {allOn ? "card" : `${ticked.size} of ${card.rates.length}`}
          </Button>
        </footer>
      )}
      {rejecting && (
        <RejectCardDialog card={card} onClose={() => setRejecting(false)} onDone={after} />
      )}
    </section>
  );
}

function RejectCardDialog({
  card,
  onClose,
  onDone,
}: {
  card: WaitingCard;
  onClose: () => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const reject = useMutation({
    mutationFn: () => rejectWaitingCard(card.client.id, note.trim()),
    onSuccess: () => {
      toast.success(`${card.client.name}: card rejected`, {
        description: `${byNames(card) || "The CSM"} has been told.`,
      });
      onClose();
      onDone();
    },
    onError: (e) => toast.error("Not rejected", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject {card.client.name}&rsquo;s card</DialogTitle>
          <DialogDescription>
            All {card.rates.length} rates waiting are rejected.
            {card.replaces_live ? " The live card stays as it is." : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim().length < 3) return void toast.error("Say why it is rejected.");
            reject.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="reject-card-note">Why it is rejected *</Label>
            <Textarea
              id="reject-card-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={reject.isPending}>
              {reject.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reject card
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The admin's view of CSMs' rate changes that went live without approval, with Undo. */
export function LiveChanges({ client, onDone }: { client: string; onDone: () => void }) {
  const [days, setDays] = useState(7);
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["rate-card-changes", days],
    queryFn: () => fetchLiveChanges(days),
  });
  const rows = useMemo(() => {
    const all = data?.changes ?? [];
    const c = client.trim().toLowerCase();
    return c ? all.filter((r) => r.client.name.toLowerCase() === c) : all;
  }, [data, client]);
  const undo = useMutation({
    mutationFn: (r: LiveChange) => undoLiveChange(r.id),
    onSuccess: (_d, r) => {
      toast.success("Change undone", {
        description: `${r.media} at ${r.client.name}: the rate before it applies again. ${r.by ?? "The CSM"} has been told.`,
      });
      qc.invalidateQueries({ queryKey: ["rate-card-changes"] });
      onDone();
    },
    onError: (e) => toast.error("Not undone", { description: friendlyError(e) }),
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          CSMs&rsquo; changes to live cards. They are already in use; undo any that are wrong. A
          summary also comes each evening.
        </p>
        <div
          className="inline-flex rounded-lg bg-muted p-1 text-xs"
          role="tablist"
          aria-label="How far back"
        >
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={days === d}
              onClick={() => setDays(d)}
              className={cn(
                "rounded-md px-2.5 py-1 font-medium",
                days === d ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {d} days
            </button>
          ))}
        </div>
      </div>
      {isLoading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={RotateCcw}
          title="No changes"
          description={`No CSM changed a live rate card in the last ${days} days.`}
        />
      ) : (
        <div className="surface-panel overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-2 text-left font-medium">When</th>
                <th className="px-3 py-2 text-left font-medium">Client</th>
                <th className="px-3 py-2 text-left font-medium">Line item</th>
                <th className="px-3 py-2 text-right font-medium">Was</th>
                <th className="px-3 py-2 text-right font-medium">Now</th>
                <th className="px-3 py-2 text-left font-medium">Change</th>
                <th className="px-3 py-2 text-left font-medium">By</th>
                <th className="px-3 py-2 text-right font-medium">
                  <span className="sr-only">Undo</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className={cn("border-b last:border-0", r.undone && "text-muted-foreground")}
                >
                  <td className="px-3 py-1.5 text-xs tabular-nums">
                    {format(new Date(r.at), "dd MMM, HH:mm")}
                  </td>
                  <td className="px-3 py-1.5">{r.client.name}</td>
                  <td className="px-3 py-1.5">
                    {r.media}
                    {r.note && (
                      <div
                        className="max-w-[240px] truncate text-[11px] text-muted-foreground"
                        title={r.note}
                      >
                        {r.note}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {r.was != null ? inr(r.was) : "—"}
                  </td>
                  <td
                    className={cn(
                      "px-3 py-1.5 text-right font-semibold tabular-nums",
                      r.undone && "line-through",
                    )}
                  >
                    {inr(r.rate)}
                  </td>
                  <td className="px-3 py-1.5">
                    <Change pct={pctOf(r.rate, r.was)} />
                  </td>
                  <td className="px-3 py-1.5 text-xs">{r.by ?? "—"}</td>
                  <td className="px-3 py-1.5 text-right">
                    {r.undone ? (
                      <span className="text-xs">Undone</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7"
                        disabled={undo.isPending}
                        onClick={() => {
                          const back =
                            r.was != null
                              ? `${inr(r.was)} applies again.`
                              : "The line item has no rate again.";
                          if (
                            window.confirm(
                              `Undo ${r.media} at ${r.client.name} (${inr(r.rate)})? ${back}`,
                            )
                          )
                            undo.mutate(r);
                        }}
                      >
                        <Undo2 className="mr-1 h-3.5 w-3.5" /> Undo
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
