import { Size } from "@/components/common/Size";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Download, Loader2, Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { completeMyLines, fetchMyMachineQueue, startLines } from "@/api/machines";
import { useShortClient } from "@/components/common/ClientName";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { exportRows } from "@/lib/export-rows";
import { friendlyError } from "@/lib/friendly-error";
import { printTable } from "@/lib/print-table";
import { cn } from "@/lib/utils";
import { AgeBadge, NO_FILTERS, WorkFilterBar, ageMatches, isMineDone, useMyOrders, whoMatches } from "./my-work";

/** The API takes this many lines in one call. */
const CHUNK = 200;
const ORDERS_SHOWN = 20;
/** With more lines than this on screen the stores start closed. */
const OPEN_UP_TO = 100;

interface Line {
  key: string;
  id: number;
  /** Still in the machine queue: nobody has taken it yet. */
  waiting: boolean;
  machine_id: number | null;
  machine: string;
  order_id: number;
  order_no: string;
  client_name: string;
  creator_name: string | null;
  date: string;
  store_no: number;
  store: string;
  location: string;
  s_no: number;
  media: string;
  width: number;
  height: number;
  qty: number;
  sft: number;
  flagged: boolean;
}

const ownKey = (id: number) => `own-${id}`;

const inChunks = async <T,>(list: T[], send: (part: T[]) => Promise<void>) => {
  for (let i = 0; i < list.length; i += CHUNK) await send(list.slice(i, i + CHUNK));
};

const groupBy = <K,>(lines: Line[], keyOf: (l: Line) => K) => {
  const groups = new Map<K, Line[]>();
  for (const l of lines) {
    const k = keyOf(l);
    const list = groups.get(k);
    if (list) list.push(l);
    else groups.set(k, [l]);
  }
  return [...groups.values()];
};

/**
 * Pick many lines, whole stores or whole orders, take them away as Excel or on paper to tick by
 * hand, then pick them again and complete them together (owner, 2026-12-25). Lines still waiting
 * on a machine become this operator's own when they are downloaded or printed.
 */
export function SelectLines() {
  const qc = useQueryClient();
  const short = useShortClient();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(ORDERS_SHOWN);
  const [confirming, setConfirming] = useState(false);
  const { data: orders, isLoading, error, refetch } = useMyOrders();
  const { data: queue } = useQuery({ queryKey: ["machine-queue"], queryFn: fetchMyMachineQueue, refetchInterval: 30_000 });

  const all = useMemo<Line[]>(() => {
    const own = (orders ?? []).flatMap((o) =>
      (o.items ?? [])
        .filter((i) => !isMineDone(i))
        .map((i): Line => {
          const store = o.stores?.find((s) => s.id === i.order_store_id);
          return {
            key: ownKey(i.id!),
            id: i.id!,
            waiting: false,
            machine_id: null,
            machine: i.parts?.length ? i.parts.map((p) => p.machine.name).join(", ") : (i.machine?.name ?? ""),
            order_id: o.id,
            order_no: o.order_no,
            client_name: o.client_name,
            creator_name: o.creator_name ?? null,
            date: String(o.date),
            store_no: store?.s_no ?? 0,
            store: store?.store_name ?? "",
            location: store?.location ?? "",
            s_no: i.s_no ?? 0,
            media: i.media,
            width: Number(i.width_inches),
            height: Number(i.height_inches),
            qty: Number(i.qty),
            sft: Number(i.total_sft) || 0,
            flagged: !!i.is_flagged,
          };
        }),
    );
    const waiting = (queue?.lines ?? []).map(
      (l): Line => ({
        key: `machine-${l.id}-${l.machine_id}`,
        id: l.id,
        waiting: true,
        machine_id: l.machine_id,
        machine: queue?.machines.find((m) => m.id === l.machine_id)?.name ?? "",
        order_id: l.order.id,
        order_no: l.order.order_no,
        client_name: l.order.client_name,
        creator_name: l.order.creator_name,
        date: l.order.date,
        store_no: l.orderStore?.s_no ?? 0,
        store: l.orderStore?.store_name ?? "",
        location: l.orderStore?.location ?? "",
        s_no: l.s_no,
        media: l.media,
        width: Number(l.width_inches),
        height: Number(l.height_inches),
        qty: Number(l.qty),
        sft: Number(l.total_sft) || 0,
        flagged: l.is_flagged,
      }),
    );
    // The oldest order first, then as the order lists its stores and lines.
    return [...own, ...waiting].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.order_id - b.order_id || a.store_no - b.store_no || a.s_no - b.s_no,
    );
  }, [orders, queue]);

  const needle = filters.q.trim().toLowerCase();
  const shown = all.filter(
    (l) =>
      (filters.media === "all" || l.media === filters.media) &&
      ageMatches(filters.age, l.date) &&
      whoMatches(filters, l) &&
      (!needle || [l.order_no, l.client_name, short(l.client_name), l.creator_name, l.store, l.location, l.media].some((v) => (v ?? "").toLowerCase().includes(needle))),
  );
  // Only what the filters leave on screen is acted on, so nothing hidden is completed by mistake.
  const chosen = shown.filter((l) => selected.has(l.key));
  const byOrder = groupBy(shown, (l) => l.order_id);
  const openByDefault = shown.length <= OPEN_UP_TO;

  const pick = (lines: Line[], on: boolean) =>
    setSelected((was) => {
      const next = new Set(was);
      lines.forEach((l) => (on ? next.add(l.key) : next.delete(l.key)));
      return next;
    });
  const stateOf = (lines: Line[]) => {
    const n = lines.filter((l) => selected.has(l.key)).length;
    return n === 0 ? false : n === lines.length ? true : ("indeterminate" as const);
  };
  const refresh = () => Promise.all([["machine-queue"], ["orders"], ["production"]].map((queryKey) => qc.invalidateQueries({ queryKey })));

  /** Makes the waiting ones among these lines this operator's; returns the lines that are now theirs. */
  const take = async (lines: Line[]) => {
    const lost = new Set<string>();
    await inChunks(
      lines.filter((l) => l.waiting),
      async (part) => {
        const { failed } = await startLines(part.map((l) => ({ id: l.id, machine_id: l.machine_id })));
        failed.forEach((f) => lost.add(`machine-${f.id}-${f.machine_id}`));
      },
    );
    if (lost.size > 0) toast.warning(`${lost.size} ${lost.size === 1 ? "line was" : "lines were"} left out`, { description: "Another operator took them first, or they were sent back." });
    return lines.filter((l) => !lost.has(l.key));
  };

  const sheet = useMutation({
    mutationFn: async (how: "excel" | "print") => {
      const lines = await take(chosen);
      if (lines.length === 0) return;
      const rows = lines.map((l) => ({
        Order: l.order_no,
        Client: short(l.client_name),
        Store: l.store,
        Location: l.location,
        "Line no": l.s_no,
        Media: l.media,
        "Width (in)": l.width,
        "Height (in)": l.height,
        Qty: l.qty,
        "Total sft": Number(l.sft.toFixed(2)),
        Machine: l.machine,
        Done: "",
      }));
      const day = new Date().toLocaleDateString("en-GB").replace(/\//g, "-");
      if (how === "excel") await exportRows(`Lines to make ${day}.xlsx`, "Lines", rows);
      else printTable(`Lines to make, ${day} (${rows.length})`, rows);
      // Still ticked, under the keys they have now that they are this operator's own.
      setSelected(new Set(lines.map((l) => ownKey(l.id))));
    },
    onError: (e) => toast.error("Couldn't make the sheet", { description: friendlyError(e) }),
    onSettled: refresh,
  });

  const complete = useMutation({
    mutationFn: async () => {
      const lines = await take(chosen.filter((l) => !l.flagged));
      let completed = 0;
      await inChunks([...new Set(lines.map((l) => l.id))], async (ids) => {
        completed += (await completeMyLines(ids)).completed;
      });
      return completed;
    },
    onSuccess: (n) => {
      toast.success(`${n} ${n === 1 ? "line" : "lines"} completed`, { description: "They are under Completed now." });
      setSelected(new Set());
    },
    onError: (e) => toast.error("Not every line was completed", { description: friendlyError(e) }),
    onSettled: refresh,
  });

  if (isLoading) return <LoadingState label="Loading your lines…" />;
  if (error && !orders) return <ErrorState title="Couldn't load your lines" error={error} onRetry={() => refetch()} />;
  if (all.length === 0) return <EmptyState icon={CheckCircle2} title="No line is waiting for you" />;

  const busy = sheet.isPending || complete.isPending;
  const held = chosen.filter((l) => l.flagged).length;
  const canComplete = chosen.length - held;
  const toTake = chosen.filter((l) => l.waiting).length;

  return (
    <>
      <WorkFilterBar value={filters} onChange={setFilters} orders={orders ?? []} label="Search lines" />
      <div className="sticky top-16 z-10 mb-4 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-sm">
        <label className="mr-auto flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
          <Checkbox checked={stateOf(shown)} disabled={shown.length === 0 || busy} onCheckedChange={(v) => pick(shown, v === true)} />
          <span className="tabular-nums">{chosen.length > 0 ? `${chosen.length} of ${shown.length} lines selected` : `Select all ${shown.length} lines`}</span>
        </label>
        <Button variant="outline" size="sm" disabled={chosen.length === 0 || busy} onClick={() => sheet.mutate("excel")}>
          {sheet.isPending && sheet.variables === "excel" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 h-4 w-4" aria-hidden />} Excel
        </Button>
        <Button variant="outline" size="sm" disabled={chosen.length === 0 || busy} onClick={() => sheet.mutate("print")}>
          {sheet.isPending && sheet.variables === "print" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Printer className="mr-1.5 h-4 w-4" aria-hidden />} Print
        </Button>
        <Button size="sm" disabled={canComplete === 0 || busy} onClick={() => setConfirming(true)}>
          {complete.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden />} Mark completed
          {canComplete > 0 && <span className="ml-1 tabular-nums">({canComplete})</span>}
        </Button>
        {(toTake > 0 || held > 0) && (
          <p className="basis-full text-xs text-muted-foreground" role="status">
            {toTake > 0 && `${toTake} waiting in the machine queue: Excel or Print makes them yours. `}
            {held > 0 && `${held} on hold: an admin must clear them before they can be completed.`}
          </p>
        )}
      </div>

      {shown.length === 0 && <EmptyState icon={CheckCircle2} title="No line matches your search and filters" />}
      <div className="space-y-4">
        {byOrder.slice(0, limit).map((lines) => {
          const o = lines[0]!;
          return (
            <section key={o.order_id} className="surface-panel overflow-hidden p-0">
              <label className="flex cursor-pointer items-center gap-3 border-b p-3 hover:bg-muted/40">
                <Checkbox checked={stateOf(lines)} disabled={busy} onCheckedChange={(v) => pick(lines, v === true)} aria-label={`Select all of ${o.order_no}`} />
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-sm font-semibold">{o.order_no}</span>
                  <span className="ml-2 text-sm text-muted-foreground">{short(o.client_name)}</span>
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">{lines.length} lines</span>
                <AgeBadge date={o.date} />
              </label>
              {groupBy(lines, (l) => l.store_no).map((rows) => {
                const s = rows[0]!;
                const id = `${o.order_id}-${s.store_no}`;
                const open = openByDefault !== toggled.has(id);
                return (
                  <div key={id} className="border-b last:border-0">
                    <div className="flex items-center gap-3 bg-blue-500/5 px-3 py-2">
                      <Checkbox checked={stateOf(rows)} disabled={busy} onCheckedChange={(v) => pick(rows, v === true)} aria-label={`Select all of ${s.store || "this store"} on ${o.order_no}`} />
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() =>
                          setToggled((was) => {
                            const next = new Set(was);
                            if (!next.delete(id)) next.add(id);
                            return next;
                          })
                        }
                        className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="font-medium">{s.store || "Store"}</span>
                          {s.location && <span className="text-muted-foreground"> · {s.location}</span>}
                        </span>
                        <span className="text-xs tabular-nums text-muted-foreground">{rows.length} lines</span>
                        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
                      </button>
                    </div>
                    {open && (
                      <ul className="divide-y">
                        {rows.map((l) => (
                          <li key={l.key}>
                            <label className={cn("flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 text-sm hover:bg-muted/40", selected.has(l.key) && "bg-primary/5")}>
                              <Checkbox checked={selected.has(l.key)} disabled={busy} onCheckedChange={(v) => pick([l], v === true)} />
                              <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{l.s_no}</span>
                              <span className="min-w-0 flex-1">
                                <span className="font-medium">{l.media}</span>
                                <span className="block text-xs tabular-nums text-muted-foreground">
                                  <Size w={l.width} h={l.height} unit="in" /> · Qty {l.qty} · {l.sft.toFixed(2)} sft{l.machine && ` · ${l.machine}`}
                                </span>
                              </span>
                              {l.flagged && <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">On hold</span>}
                              {l.waiting && <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-xs font-medium text-blue-700 dark:text-blue-300">In machine queue</span>}
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
        {byOrder.length > limit && (
          <div className="text-center">
            <Button variant="outline" size="sm" onClick={() => setLimit((v) => v + ORDERS_SHOWN)}>
              Show {Math.min(ORDERS_SHOWN, byOrder.length - limit)} more of {byOrder.length - limit} orders
            </Button>
          </div>
        )}
      </div>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Mark {canComplete} {canComplete === 1 ? "line" : "lines"} completed?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They move to Completed and the CSM is told. {held > 0 && `${held} on hold ${held === 1 ? "is" : "are"} left out. `}You can reopen a line from its order.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => complete.mutate()}>Mark completed</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
