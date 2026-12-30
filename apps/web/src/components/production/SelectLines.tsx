import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Download, Loader2, Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { completeMyLines, type MyLine } from "@/api/machines";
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
import { LineTags, lineKey, useRefreshWork } from "./MyQueue";
import { AgeBadge, NO_FILTERS, WorkFilterBar, lineMatches, useMyQueue } from "./my-work";

/** The API takes this many lines in one call. */
const CHUNK = 200;
const ORDERS_SHOWN = 20;
/** With more lines than this on screen the stores start closed. */
const OPEN_UP_TO = 100;

const inChunks = async <T,>(list: T[], send: (part: T[]) => Promise<void>) => {
  for (let i = 0; i < list.length; i += CHUNK) await send(list.slice(i, i + CHUNK));
};

const groupBy = <K,>(lines: MyLine[], keyOf: (l: MyLine) => K) => {
  const groups = new Map<K, MyLine[]>();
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
 * hand, then pick them again and complete them together (owner, 2026-12-25). Taking a sheet starts
 * nothing: a line belongs to whoever completes it (2026-12-29).
 */
export function SelectLines() {
  const refresh = useRefreshWork();
  const short = useShortClient();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(ORDERS_SHOWN);
  const [confirming, setConfirming] = useState(false);
  const { data, isLoading, error, refetch } = useMyQueue();

  const all = useMemo(
    () =>
      // The oldest order first, then as the order lists its stores and lines.
      [...(data?.lines ?? [])].sort(
        (a, b) =>
          new Date(a.order.date).getTime() - new Date(b.order.date).getTime() ||
          a.order.id - b.order.id ||
          (a.orderStore?.s_no ?? 0) - (b.orderStore?.s_no ?? 0) ||
          a.s_no - b.s_no,
      ),
    [data],
  );
  const shown = all.filter((l) => lineMatches(filters, l, short));
  // Only what the filters leave on screen is acted on, so nothing hidden is completed by mistake.
  const chosen = shown.filter((l) => selected.has(lineKey(l)));
  const byOrder = groupBy(shown, (l) => l.order.id);
  const openByDefault = shown.length <= OPEN_UP_TO;

  const pick = (lines: MyLine[], on: boolean) =>
    setSelected((was) => {
      const next = new Set(was);
      lines.forEach((l) => (on ? next.add(lineKey(l)) : next.delete(lineKey(l))));
      return next;
    });
  const stateOf = (lines: MyLine[]) => {
    const n = lines.filter((l) => selected.has(lineKey(l))).length;
    return n === 0 ? false : n === lines.length ? true : ("indeterminate" as const);
  };
  const sheet = useMutation({
    mutationFn: async (how: "excel" | "print") => {
      const rows = chosen.map((l) => ({
        Order: l.order.order_no,
        Client: short(l.order.client_name),
        Store: l.orderStore?.store_name ?? "",
        Location: l.orderStore?.location ?? "",
        "Line no": l.s_no,
        Media: l.media,
        "Width (in)": Number(l.width_inches),
        "Height (in)": Number(l.height_inches),
        Qty: Number(l.qty),
        "Total sft": Number(Number(l.total_sft).toFixed(2)),
        Machine: l.machine?.name ?? "",
        Urgent: l.urgent ? "Urgent" : "",
        Done: "",
      }));
      const day = new Date().toLocaleDateString("en-GB").replace(/\//g, "-");
      if (how === "excel") await exportRows(`Lines to make ${day}.xlsx`, "Lines", rows);
      else printTable(`Lines to make, ${day} (${rows.length})`, rows);
    },
    onError: (e) => toast.error("Couldn't make the sheet", { description: friendlyError(e) }),
  });

  const complete = useMutation({
    mutationFn: async () => {
      const lines = chosen.filter((l) => !l.is_flagged).map((l) => ({ id: l.id, machine_id: l.machine_id }));
      let completed = 0;
      await inChunks(lines, async (part) => {
        completed += (await completeMyLines(part)).completed;
      });
      return { completed, left: lines.length - completed };
    },
    onSuccess: ({ completed: n, left }) => {
      toast.success(`${n} ${n === 1 ? "line" : "lines"} completed`, {
        description: left > 0 ? `${left} left out: another operator completed ${left === 1 ? "it" : "them"} first, or ${left === 1 ? "it was" : "they were"} sent back.` : "They are under Completed now.",
      });
      setSelected(new Set());
    },
    onError: (e) => toast.error("Not every line was completed", { description: friendlyError(e) }),
    onSettled: refresh,
  });

  if (isLoading) return <LoadingState label="Loading your lines…" />;
  if (!data) return <ErrorState title="Couldn't load your lines" error={error} onRetry={() => refetch()} />;
  if (all.length === 0) return <EmptyState icon={CheckCircle2} title="No line is waiting for you" />;

  const busy = sheet.isPending || complete.isPending;
  const held = chosen.filter((l) => l.is_flagged).length;
  const canComplete = chosen.length - held;

  return (
    <>
      <WorkFilterBar value={filters} onChange={setFilters} lines={all} label="Search lines" />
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
        {held > 0 && (
          <p className="basis-full text-xs text-muted-foreground" role="status">
            {held} on hold: an admin must clear them before they can be completed.
          </p>
        )}
      </div>

      {shown.length === 0 && <EmptyState icon={CheckCircle2} title="No line matches your search and filters" />}
      <div className="space-y-4">
        {byOrder.slice(0, limit).map((lines) => {
          const { order: o, since } = lines[0]!;
          return (
            <section key={o.id} className="surface-panel overflow-hidden p-0">
              <label className="flex cursor-pointer items-center gap-3 border-b p-3 hover:bg-muted/40">
                <Checkbox checked={stateOf(lines)} disabled={busy} onCheckedChange={(v) => pick(lines, v === true)} aria-label={`Select all of ${o.order_no}`} />
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-sm font-semibold">{o.order_no}</span>
                  <span className="ml-2 text-sm text-muted-foreground"><NameText>{short(o.client_name)}</NameText></span>
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">{lines.length} lines</span>
                <AgeBadge date={since} />
              </label>
              {groupBy(lines, (l) => l.orderStore?.s_no ?? 0).map((rows) => {
                const s = rows[0]!.orderStore;
                const id = `${o.id}-${s?.s_no ?? 0}`;
                const open = openByDefault !== toggled.has(id);
                return (
                  <div key={id} className="border-b last:border-0">
                    <div className="flex items-center gap-3 bg-blue-500/5 px-3 py-2">
                      <Checkbox checked={stateOf(rows)} disabled={busy} onCheckedChange={(v) => pick(rows, v === true)} aria-label={`Select all of ${s?.store_name || "this store"} on ${o.order_no}`} />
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
                          <span className="font-medium">{s?.store_name || "Store"}</span>
                          {s?.location && <span className="text-muted-foreground"> · <NameText>{s.location}</NameText></span>}
                        </span>
                        <span className="text-xs tabular-nums text-muted-foreground">{rows.length} lines</span>
                        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
                      </button>
                    </div>
                    {open && (
                      <ul className="divide-y">
                        {rows.map((l) => (
                          <li key={lineKey(l)}>
                            <label className={cn("flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 text-sm hover:bg-muted/40", selected.has(lineKey(l)) && "bg-primary/5")}>
                              <Checkbox checked={selected.has(lineKey(l))} disabled={busy} onCheckedChange={(v) => pick([l], v === true)} />
                              <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{l.s_no}</span>
                              <span className="min-w-0 flex-1">
                                <span className="font-medium"><NameText>{l.media}</NameText></span>
                                <span className="block text-xs tabular-nums text-muted-foreground">
                                  <Size w={l.width_inches} h={l.height_inches} unit="in" /> · Qty {Number(l.qty)} · {Number(l.total_sft).toFixed(2)} sft{l.machine && ` · ${l.machine.name}`}
                                </span>
                                <LineTags line={l} />
                              </span>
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
              They move to Completed and the CSM is told. {held > 0 && `${held} on hold ${held === 1 ? "is" : "are"} left out. `}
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
