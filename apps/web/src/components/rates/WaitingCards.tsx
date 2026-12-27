import { ClientName, useShortClient } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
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
 * left (a row of chips on a phone) and sees the whole card: each rate next to the rate in force,
 * ticked to approve, with the figure editable. Approve and Reject stick to the bottom of the
 * screen while the page scrolls. A CSM sees their own cards waiting, without the buttons.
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
            ? "Only rates below the standard, or with no standard set, show here: one item per client."
            : "Your rates below the standard wait here until the admin approves them."
        }
      />
    );
  }
  return (
    <div className={cn("grid items-start gap-4", cards.length > 1 && "lg:grid-cols-[220px_minmax(0,1fr)]")}>
      {/* A row of chips on narrow screens; a list beside the card on wide ones, held under the
          kinds strip while the card scrolls. */}
      {/* With one card waiting there is nothing to choose: the card gets the whole width. */}
      <ul
        hidden={cards.length < 2}
        className="flex gap-2 overflow-x-auto pb-1 lg:surface-panel lg:sticky lg:top-[calc(8rem+env(safe-area-inset-top))] lg:block lg:max-h-[70vh] lg:divide-y lg:overflow-y-auto lg:p-0 lg:pb-0"
        aria-label="Clients waiting"
      >
        {cards.map((c) => {
          const on = selected?.client.id === c.client.id;
          return (
            <li key={c.client.id} className="shrink-0 lg:shrink">
              <button
                type="button"
                onClick={() => onPick(c.client.name)}
                className={cn(
                  "w-56 rounded-lg border bg-card px-3 py-2.5 text-left text-sm hover:bg-muted/60 lg:w-full lg:rounded-none lg:border-0",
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

/** The calls that decide a card: the Admin's own unless an approver's page passes others. */
export interface CardDecider {
  approve: (clientId: number, data: Parameters<typeof approveWaitingCard>[1]) => Promise<{ approved: number; left_out: number }>;
  reject: (clientId: number, note: string) => Promise<unknown>;
}
const ADMIN_DECIDER: CardDecider = { approve: approveWaitingCard, reject: rejectWaitingCard };

export function CardReview({
  card,
  isAdmin,
  onDone,
  decider = ADMIN_DECIDER,
}: {
  card: WaitingCard;
  /** May decide it: the Admin, or an approver on their own page. */
  isAdmin: boolean;
  onDone: () => void;
  decider?: CardDecider;
}) {
  const short = useShortClient();
  const qc = useQueryClient();
  const [ticked, setTicked] = useState<Set<number>>(() => new Set(card.rates.map((r) => r.id)));
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  // The buttons stick to the bottom of the screen, so opening a card needs no scrolling.
  const box = useRef<HTMLElement>(null);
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
      decider.approve(card.client.id, {
        leave_out: card.rates.filter((r) => !ticked.has(r.id)).map((r) => r.id),
        rates: changed
          .filter((r) => ticked.has(r.id))
          .map((r) => ({ id: r.id, rate: Number(edits[r.id]) })),
        note: note.trim() || null,
      }),
    onSuccess: (r) => {
      toast.success(`${short(card.client.name)}: card approved`, {
        description: `${r.approved} rate${r.approved === 1 ? "" : "s"} live${r.left_out ? `, ${r.left_out} left out` : ""}. ${byNames(card) || "The CSM"} has been told.`,
      });
      after();
    },
    onError: (e) => toast.error("Not approved", { description: friendlyError(e) }),
  });
  const allOn = ticked.size === card.rates.length;
  const toggle = (id: number, v: boolean) =>
    setTicked((s) => {
      const n = new Set(s);
      if (v) n.add(id);
      else n.delete(id);
      return n;
    });

  return (
    <section
      ref={box}
      // The page scrolls, not the card: Approve and Reject stick to the bottom of the screen on
      // a phone and a laptop alike. overflow-clip keeps the rounded corners without making the
      // card a scroll box, which would stop the buttons sticking.
      className="surface-panel scroll-mt-28 overflow-clip p-0"
      aria-label={`${short(card.client.name)} rate card`}
    >
      <header className="border-b px-4 py-3">
        <p className="text-base font-semibold"><ClientName name={card.client.name} /></p>
        <p className="text-xs text-muted-foreground">
          {card.replaces_live
            ? card.is_upload
              ? "From a new uploaded card. Rates at or above the standard are live already; these need you."
              : "Rates below the standard, for a client whose card is live."
            : "The client's first rate card."}{" "}
          CSM: {card.client.csm?.name ?? "house client"}. Sent by {byNames(card) || "a CSM"}.
        </p>
      </header>

      {/* Column heads on a wide screen; on a phone each rate is a small block of its own. */}
      <div className="hidden grid-cols-[2.5rem_minmax(0,1fr)_5.5rem_7.5rem_4.5rem_5rem] items-center gap-2 border-b bg-muted px-3 py-2 text-xs font-medium text-muted-foreground md:grid">
        <span>
          {isAdmin && (
            <Checkbox
              checked={allOn}
              onCheckedChange={(v) => setTicked(v ? new Set(card.rates.map((r) => r.id)) : new Set())}
              aria-label="Tick every rate"
            />
          )}
        </span>
        <span>Line item</span>
        <span className="text-right">Now</span>
        <span className="text-right">New (₹/sft)</span>
        <span>Change</span>
        <span>From</span>
      </div>
      {isAdmin && (
        <label className="flex min-h-11 items-center gap-3 border-b bg-muted px-4 text-sm font-medium md:hidden">
          <Checkbox
            checked={allOn}
            onCheckedChange={(v) => setTicked(v ? new Set(card.rates.map((r) => r.id)) : new Set())}
          />
          {allOn ? "All rates ticked" : `${ticked.size} of ${card.rates.length} ticked`}
        </label>
      )}

      <ul>
        {card.rates.map((r) => {
          const on = ticked.has(r.id);
          const shown = edits[r.id] ?? String(r.rate);
          return (
            <li
              key={r.id}
              className={cn(
                "grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 border-b px-3 py-2.5 last:border-0 md:grid-cols-[2.5rem_minmax(0,1fr)_5.5rem_7.5rem_4.5rem_5rem] md:py-1.5",
                !on && "bg-muted/30",
              )}
            >
              <span className="row-span-2 md:row-span-1">
                {isAdmin && (
                  <Checkbox
                    checked={on}
                    onCheckedChange={(v) => toggle(r.id, v === true)}
                    aria-label={`Approve ${r.media}`}
                    className="h-5 w-5"
                  />
                )}
              </span>
              <div className={cn("min-w-0", !on && "opacity-50")}>
                <div className="font-medium">{r.media}</div>
                <div className="text-[11px] text-muted-foreground">{r.standard != null ? `Standard ${inr(r.standard)}` : "No standard rate set"}</div>
                {r.note && (
                  <div className="truncate text-[11px] text-muted-foreground" title={r.note}>
                    {r.note}
                  </div>
                )}
              </div>
              <span
                className={cn(
                  "text-right text-sm tabular-nums text-muted-foreground max-md:hidden",
                  !on && "opacity-50",
                )}
              >
                {r.current != null ? inr(r.current) : "—"}
              </span>
              <div className={cn("justify-self-end", !on && "opacity-50")}>
                {isAdmin ? (
                  <Input
                    value={shown}
                    onChange={(e) =>
                      setEdits((s) => ({ ...s, [r.id]: e.target.value.replace(/[^\d.]/g, "") }))
                    }
                    inputMode="decimal"
                    disabled={!on}
                    className={cn(
                      "h-10 w-28 text-right tabular-nums md:h-8",
                      Number(shown) !== r.rate && "border-primary ring-1 ring-primary/30",
                    )}
                    aria-label={`${r.media} rate`}
                  />
                ) : (
                  <span className="font-semibold tabular-nums">{inr(r.rate)}</span>
                )}
              </div>
              {/* Phone: "Now", the change and the date sit on a second line under the name. */}
              <div
                className={cn(
                  "col-span-2 col-start-2 flex items-center gap-3 text-xs text-muted-foreground md:contents",
                  !on && "opacity-50",
                )}
              >
                <span className="tabular-nums md:hidden">
                  Now {r.current != null ? inr(r.current) : "—"}
                </span>
                <span>
                  <Change pct={pctOf(Number(shown) || r.rate, r.current)} />
                </span>
                <span className="tabular-nums">
                  <span className="md:hidden">from </span>
                  {format(new Date(r.effective_from), "dd MMM yy")}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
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

      {isAdmin && (
        <footer className="sticky bottom-0 z-10 grid gap-2 border-t bg-card/95 px-3 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-6px_16px_-8px_rgb(0_0_0/0.2)] backdrop-blur sm:flex sm:flex-wrap sm:items-center sm:px-4">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Note to the CSM (optional)"
            className="h-11 min-w-[180px] flex-1 sm:h-10"
            aria-label="Note to the CSM"
          />
          <div data-actions="" className="grid grid-cols-[auto_1fr] gap-2 sm:flex">
            <Button
              variant="outline"
              className="h-11 sm:h-10"
              onClick={() => setRejecting(true)}
              disabled={approve.isPending}
            >
              <X className="mr-1 h-4 w-4" /> Reject
            </Button>
            <Button
              className="h-11 sm:h-10"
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
          </div>
        </footer>
      )}
      {rejecting && (
        <RejectCardDialog card={card} decider={decider} onClose={() => setRejecting(false)} onDone={after} />
      )}
    </section>
  );
}

function RejectCardDialog({
  card,
  decider,
  onClose,
  onDone,
}: {
  card: WaitingCard;
  decider: CardDecider;
  onClose: () => void;
  onDone: () => void;
}) {
  const short = useShortClient();
  const [note, setNote] = useState("");
  const reject = useMutation({
    mutationFn: () => decider.reject(card.client.id, note.trim()),
    onSuccess: () => {
      toast.success(`${short(card.client.name)}: card rejected`, {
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
          <DialogTitle>Reject <ClientName name={card.client.name} />&rsquo;s card</DialogTitle>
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
  const short = useShortClient();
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
  const t = useTableTools(
    rows,
    {
      When: { date: (r) => r.at },
      Was: { number: (r) => r.was, unit: "₹" },
      Now: { number: (r) => r.rate, unit: "₹" },
      Client: (r) => r.client.name,
      "Line item": (r) => r.media,
      By: (r) => r.by ?? "",
    },
    { more: (r) => r.note ?? "", placeholder: "Search client, line item or CSM" },
  );
  const undo = useMutation({
    mutationFn: (r: LiveChange) => undoLiveChange(r.id),
    onSuccess: (_d, r) => {
      toast.success("Change undone", {
        description: `${r.media} at ${short(r.client.name)}: the rate before it applies again. ${r.by ?? "The CSM"} has been told.`,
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
          <div className="border-b p-3">{t.bar}</div>
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-2 text-left font-medium">When{t.filter("When")}</th>
                <th className="px-3 py-2 text-left font-medium">Client{t.filter("Client")}</th>
                <th className="px-3 py-2 text-left font-medium">Line item{t.filter("Line item")}</th>
                <th className="px-3 py-2 text-right font-medium">Was{t.filter("Was")}</th>
                <th className="px-3 py-2 text-right font-medium">Now{t.filter("Now")}</th>
                <th className="px-3 py-2 text-left font-medium">Change</th>
                <th className="px-3 py-2 text-left font-medium">By{t.filter("By")}</th>
                <th className="px-3 py-2 text-right font-medium">
                  <span className="sr-only">Undo</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && <NoMatch cols={8} />}
              {t.rows.map((r) => (
                <tr
                  key={r.id}
                  className={cn("border-b last:border-0", r.undone && "text-muted-foreground")}
                >
                  <td className="px-3 py-1.5 text-xs tabular-nums">
                    {format(new Date(r.at), "dd MMM, HH:mm")}
                  </td>
                  <td className="px-3 py-1.5"><ClientName name={r.client.name} /></td>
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
                              `Undo ${r.media} at ${short(r.client.name)} (${inr(r.rate)})? ${back}`,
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
