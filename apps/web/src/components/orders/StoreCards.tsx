import { NameText } from "@/components/common/NameText";
import { useState, type ReactNode } from "react";
import { format } from "date-fns";
import { ChevronDown, PackageCheck } from "lucide-react";
import type { OrderItem, OrderStore } from "@sb-oms/shared-types";
import { TableSearch } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { inr } from "@/lib/format";
import { storeLines } from "@/lib/redo";
import { cn } from "@/lib/utils";

type State = "INSTALLED" | "READY" | "PRINTING" | "WAITING";
type View = "all" | "ready" | "open" | "installed";

const STATE: Record<State, { label: string; tone: string }> = {
  INSTALLED: { label: "Installed", tone: "bg-success/15 text-success" },
  READY: { label: "Ready", tone: "bg-brand-orange/15 text-brand-orange" },
  PRINTING: { label: "In printing", tone: "bg-info/15 text-info" },
  WAITING: { label: "Not printed", tone: "bg-muted text-muted-foreground" },
};
const VIEWS: { key: View; label: string }[] = [
  { key: "all", label: "All" },
  { key: "ready", label: "Ready" },
  { key: "open", label: "Not ready" },
  { key: "installed", label: "Installed" },
];
const PAGE = 25;

const itemsOf = (s: OrderStore): OrderItem[] => s.items ?? [];
/** The lines the store waits for: no transportation, and no line made again that is not in its place yet. */
const waitedOf = (s: OrderStore) => storeLines(itemsOf(s));
const madeOf = (s: OrderStore) => waitedOf(s).filter((i) => i.production_completed || i.installed_at).length;
/** A line given to an operator and not finished. Only the order's CSM and an admin may install it. */
export const inProduction = (s: OrderStore) => !s.no_printing && waitedOf(s).some((i) => !i.installed_at && ((i.assignments?.length ?? 0) > 0 || !!i.redo_state) && !i.production_completed);
const stateOf = (s: OrderStore): State => {
  if (s.installed_at) return "INSTALLED";
  if (s.no_printing || (waitedOf(s).length > 0 && madeOf(s) === waitedOf(s).length)) return "READY";
  return inProduction(s) || madeOf(s) > 0 ? "PRINTING" : "WAITING";
};
const inView = (state: State, view: View) =>
  view === "all" || (view === "ready" ? state === "READY" : view === "installed" ? state === "INSTALLED" : state === "PRINTING" || state === "WAITING");

/**
 * An order's stores, one closed card each (owner, 2026-12-22), so each store reads on its own.
 * Tick the stores that are up and mark them installed together.
 */
export function StoreCards({
  stores,
  canInstall,
  canInstallUnmade,
  busy,
  showMoney,
  onInstall,
  meta,
  actions,
  items,
  viewToggle,
}: {
  stores: OrderStore[];
  canInstall: boolean;
  /** Also stores still in production: the order's CSM and an admin (owner, 2026-12-25). */
  canInstallUnmade: boolean;
  busy: boolean;
  showMoney: boolean;
  onInstall: (ids: number[]) => Promise<boolean>;
  meta: (store: OrderStore) => ReactNode;
  actions: (store: OrderStore) => ReactNode;
  items: (store: OrderStore) => ReactNode;
  /** Simple or Detailed, shown beside the search. */
  viewToggle?: ReactNode;
}) {
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [opened, setOpened] = useState<Set<number>>(() => new Set(stores.length === 1 ? [stores[0]!.id] : []));

  const rows = stores.map((s) => ({ s, state: stateOf(s) }));
  const count = (v: View) => rows.filter((r) => inView(r.state, v)).length;
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows.filter(({ s, state }) => {
    if (!inView(state, view)) return false;
    const text = `s${String(s.s_no).padStart(2, "0")} ${s.store_name} ${s.location} ${s.po_number ?? ""} ${itemsOf(s).map((i) => `${i.media} ${i.po_number ?? ""}`).join(" ")}`.toLowerCase();
    return terms.every((t) => text.includes(t));
  });
  const shown = found.slice(0, limit);
  const canTick = (r: (typeof rows)[number]) => canInstall && r.state !== "INSTALLED" && (canInstallUnmade || !inProduction(r.s));
  // Only what can still be marked, so a store installed meanwhile drops out.
  const picked = rows.filter((r) => ticked.has(r.s.id) && canTick(r));
  const readyFound = found.filter((r) => r.state === "READY" && canTick(r));
  const allReady = readyFound.length > 0 && readyFound.every((r) => ticked.has(r.s.id));
  const unprinted = picked.filter((r) => r.state !== "READY").length;
  const flip = (set: Set<number>, ids: number[], on: boolean) => {
    const next = new Set(set);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    return next;
  };

  return (
    <div className="border-t">
      {stores.length === 1 && viewToggle && <div className="flex px-3 pt-2.5 sm:px-4">{viewToggle}</div>}
      {stores.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:px-4">
          <ViewTabs
            label="Stores"
            views={VIEWS}
            value={view}
            counts={{ all: count("all"), ready: count("ready"), open: count("open"), installed: count("installed") }}
            onChange={(v) => {
              setView(v);
              setLimit(PAGE);
            }}
          />
          {/* The view buttons stay right beside the search, whatever the width. */}
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
          <TableSearch
            value={query}
            onChange={(v) => {
              setQuery(v);
              setLimit(PAGE);
            }}
            placeholder="Search store, area, PO or item"
            className="sm:w-72"
          />
          {viewToggle}
          </div>
          {readyFound.length > 0 && (
            <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm sm:ml-auto">
              <Checkbox checked={allReady} onCheckedChange={(v) => setTicked((t) => flip(t, readyFound.map((r) => r.s.id), v === true))} />
              Select all {readyFound.length} ready
            </label>
          )}
        </div>
      )}

      <ul className="grid gap-2 px-3 pb-3 pt-2 sm:px-4">
        {shown.map((r) => {
          const { s, state } = r;
          const open = opened.has(s.id);
          const lines = waitedOf(s).length;
          const on = ticked.has(s.id) && canTick(r);
          return (
            <li key={s.id} className={cn("overflow-hidden rounded-xl border bg-card", on && "border-primary ring-1 ring-primary")}>
              <div className="flex items-stretch">
                {canInstall && (
                  <label className={cn("flex w-12 shrink-0 items-center justify-center", canTick(r) && "cursor-pointer hover:bg-muted/50")}>
                    <Checkbox
                      checked={on}
                      disabled={!canTick(r) || busy}
                      onCheckedChange={(v) => setTicked((t) => flip(t, [s.id], v === true))}
                      aria-label={`Select ${s.store_name}`}
                    />
                  </label>
                )}
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpened((o) => flip(o, [s.id], !open))}
                  className={cn(
                    "flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    !canInstall && "pl-3",
                  )}
                >
                  <span className="rounded-md bg-primary/10 px-2 py-1 font-mono text-xs font-semibold text-primary">S{String(s.s_no).padStart(2, "0")}</span>
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block truncate font-semibold">{s.store_name}</span>
                    <span className="block truncate text-sm text-muted-foreground"><NameText>{s.location}</NameText></span>
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {lines} {lines === 1 ? "line" : "lines"}, {madeOf(s)} of {lines} made
                    {s.field_done_at && <span className="block">Field team done {format(new Date(s.field_done_at), "dd MMM")}</span>}
                  </span>
                  {showMoney && s.total_amount !== undefined && <span className="font-semibold tabular-nums">{inr(s.total_amount)}</span>}
                  <span className={cn("rounded-full px-2.5 py-1 text-xs font-medium", STATE[state].tone)}>{STATE[state].label}</span>
                  <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
                </button>
              </div>
              {!open && s.install_reject_reason && !s.installed_at && (
                <p className="border-t bg-brand-orange/5 px-4 py-2 text-xs">Sent back: {s.install_reject_reason}</p>
              )}
              {open && (
                <div className="border-t">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/20 px-3 py-2">
                    {meta(s)}
                    <div className="flex flex-wrap items-center gap-2">
                      {actions(s)}
                      {canTick(r) && (
                        <Button size="sm" disabled={busy} onClick={() => onInstall([s.id])}>
                          <PackageCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Mark installed
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="px-1">{items(s)}</div>
                </div>
              )}
            </li>
          );
        })}
        {shown.length === 0 && <li className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No store matches.</li>}
      </ul>

      {found.length > shown.length && (
        <div className="pb-4 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
            Show {Math.min(PAGE, found.length - shown.length)} more of {found.length - shown.length} stores
          </Button>
        </div>
      )}

      {picked.length > 0 && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t bg-card px-4 py-3 shadow-[0_-4px_12px_-6px_rgb(0_0_0/0.15)] sm:px-6">
          <span className="text-sm font-medium">
            {picked.length} {picked.length === 1 ? "store" : "stores"} selected
          </span>
          {unprinted > 0 && <span className="text-xs text-brand-orange">{unprinted} not finished in printing</span>}
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setTicked(new Set())}>
            Clear
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              if (await onInstall(picked.map((r) => r.s.id))) setTicked(new Set());
            }}
          >
            <PackageCheck className="mr-1.5 h-4 w-4" aria-hidden /> Mark {picked.length} installed
          </Button>
        </div>
      )}
    </div>
  );
}
