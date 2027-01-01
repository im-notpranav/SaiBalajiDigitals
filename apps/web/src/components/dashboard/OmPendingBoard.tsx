import { ClientName, useShortClient } from "@/components/common/ClientName";
import { useColumnFilters } from "@/components/common/ColumnFilter";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { apiFetch } from "@/api/client";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { rowOpen, useRowLink } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { inr } from "@/lib/format";
import { STAGE_ORDER, STAGE_STYLES, type StageKey } from "@/lib/order-stage";
import { cn } from "@/lib/utils";
import { formatCurrency } from "./DashboardBits";

/**
 * The Admin's view of open work: every open order in one table, aged from the
 * order date (0–5 days green, 6–10 orange, 11+ red), with where it is stuck, filters, search
 * and sorting. Simple is one line for each CSM; Detailed is the whole table (owner, 2027-01-01).
 */

interface PendingRow {
  id: number;
  order_no: string;
  client_name: string;
  date: string;
  status: string;
  stage: StageKey;
  days: number;
  tone: "green" | "orange" | "red";
  value: number;
  locations: string;
}
interface PendingGroup {
  csm_id: number | null;
  csm: string;
  local: PendingRow[];
  non_local: PendingRow[];
  total: number;
  oldest: number;
  tones: { green: number; orange: number; red: number };
}
type Row = PendingRow & { csm: string; csmKey: string; area: "local" | "non_local" };
type Tone = PendingRow["tone"];
type SortKey = "days" | "value" | "csm" | "client" | "stage" | "order";

const TONE_TEXT: Record<Tone, string> = { green: "text-success", orange: "text-warning", red: "text-destructive" };
const TONE_DOT: Record<Tone, string> = { green: "bg-success", orange: "bg-warning", red: "bg-destructive" };
const TONE_LABEL: Record<Tone, string> = { green: "0–5 days", orange: "6–10 days", red: "11+ days" };
const PAGE = 40;
/** What has to be done next at each stage. */
const NEXT_STEP: Record<StageKey, string> = {
  unassigned: "Give it to production",
  production: "Finish making it",
  installation: "Install it",
  billing: "Make the bill",
  payment: "Collect the payment",
  completed: "",
};

/** Simple or Detailed, remembered for this person on this device. */
function useBoardView() {
  const key = `sb-pending-view:${useAuth().user?.id ?? "anyone"}`;
  const [view, setView] = useState<"simple" | "detailed">(() => {
    try {
      return localStorage.getItem(key) === "detailed" ? "detailed" : "simple";
    } catch {
      return "simple";
    }
  });
  const choose = (v: "simple" | "detailed") => {
    setView(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      /* it still changes for now */
    }
  };
  return [view, choose] as const;
}

export function OmPendingBoard() {
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard", "pending-by-csm"],
    queryFn: () => apiFetch<{ csms: PendingGroup[]; total: number }>("/dashboard/pending-by-csm"),
    refetchInterval: 120_000,
  });
  const link = useRowLink();
  const short = useShortClient();
  const [view, setView] = useBoardView();
  const [q, setQ] = useState("");
  const [tone, setTone] = useState<Tone | "all">("all");
  const [area, setArea] = useState<"all" | "local" | "non_local">("all");
  const [stage, setStage] = useState<StageKey | "all">("all");
  const [csm, setCsm] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "days", desc: false });
  const [shown, setShown] = useState(PAGE);

  const rows: Row[] = useMemo(
    () =>
      (data?.csms ?? []).flatMap((g) => {
        const csmKey = String(g.csm_id ?? g.csm);
        return [
          ...g.local.map((r) => ({ ...r, csm: g.csm, csmKey, area: "local" as const })),
          ...g.non_local.map((r) => ({ ...r, csm: g.csm, csmKey, area: "non_local" as const })),
        ];
      }),
    [data],
  );

  // Every filter but the one a tile stands for, so the tile shows what picking it would give.
  const matches = (r: Row, skip?: "tone" | "area" | "stage" | "csm") => {
    const needle = q.trim().toLowerCase();
    return (
      (skip === "tone" || tone === "all" || r.tone === tone) &&
      (skip === "area" || area === "all" || r.area === area) &&
      (skip === "stage" || stage === "all" || r.stage === stage) &&
      (skip === "csm" || csm === "all" || r.csmKey === csm) &&
      (!needle || r.order_no.toLowerCase().includes(needle) || r.client_name.toLowerCase().includes(needle) || short(r.client_name).toLowerCase().includes(needle) || r.locations.toLowerCase().includes(needle))
    );
  };

  const sorted = useMemo(() => {
    const out = rows.filter((r) => matches(r));
    const dir = sort.desc ? -1 : 1;
    const by: Record<SortKey, (a: Row, b: Row) => number> = {
      days: (a, b) => a.days - b.days,
      value: (a, b) => a.value - b.value,
      csm: (a, b) => a.csm.localeCompare(b.csm),
      client: (a, b) => a.client_name.localeCompare(b.client_name),
      stage: (a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage),
      order: (a, b) => a.order_no.localeCompare(b.order_no),
    };
    return out.sort((a, b) => dir * by[sort.key](a, b) || a.days - b.days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, tone, area, stage, csm, sort]);
  const cols = useColumnFilters(sorted, {
    order: (r) => r.order_no,
    client: (r) => short(r.client_name),
    csm: (r) => r.csm,
    area: (r) => (r.area === "local" ? "Base City" : "Out of Base City"),
    stage: (r) => STAGE_STYLES[r.stage]?.label ?? r.status,
    value: { number: (r) => r.value, unit: "₹" },
    days: { number: (r) => r.days, unit: "days" },
  }, { sortable: false });
  const filtered = cols.filtered;

  const toneCount = (t: Tone) => rows.filter((r) => r.tone === t && matches(r, "tone")).length;
  const areaCount = (a: Row["area"]) => rows.filter((r) => r.area === a && matches(r, "area")).length;
  const stageCount = (s: StageKey) => rows.filter((r) => r.stage === s && matches(r, "stage")).length;
  const filteredValue = filtered.reduce((sum, r) => sum + r.value, 0);
  const csmOptions = useMemo(
    () =>
      (data?.csms ?? [])
        .map((g) => ({ key: String(g.csm_id ?? g.csm), name: g.csm, total: g.total, red: g.tones.red }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data],
  );
  const anyFilter = q.trim() !== "" || tone !== "all" || area !== "all" || stage !== "all" || csm !== "all" || cols.active > 0;
  const clear = () => {
    setQ("");
    setTone("all");
    setArea("all");
    setStage("all");
    setCsm("all");
    cols.clear();
  };
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key === "days" || key === "value" }));

  if (isLoading) return <section className="surface-panel h-64 animate-pulse" aria-label="Loading pending orders" />;
  if (!data) return null;

  return (
    <section className="surface-panel p-3 sm:p-4" aria-labelledby="pending-orders">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pending-orders" className="text-base font-semibold">
          Pending orders
        </h2>
        <ViewTabs
          label="Pending orders view"
          views={[{ key: "simple", label: "Simple" }, { key: "detailed", label: "Detailed" }]}
          value={view}
          onChange={setView}
        />
        <p className="w-full text-[13px] text-muted-foreground">Every open order, whatever its date. Aged from the order date · refreshes every 2 minutes</p>
      </div>
      {view === "simple" ? (
        <ByCsm
          csms={data.csms}
          onOpen={(key) => {
            clear();
            setCsm(key);
            setView("detailed");
          }}
        />
      ) : (
        <>

      {/* Tiles: each one is also a filter. */}
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label={anyFilter ? "Showing" : "Open orders"} value={String(filtered.length)} sub={`${inr(filteredValue)} value`} active={!anyFilter} onClick={clear} />
        {(["red", "orange", "green"] as const).map((t) => (
          <Tile
            key={t}
            label={TONE_LABEL[t]}
            value={String(toneCount(t))}
            dot={TONE_DOT[t]}
            valueClass={TONE_TEXT[t]}
            active={tone === t}
            onClick={() => setTone(tone === t ? "all" : t)}
          />
        ))}
        <Tile label="Base City" value={String(areaCount("local"))} active={area === "local"} onClick={() => setArea(area === "local" ? "all" : "local")} />
        <Tile label="Out of Base City" value={String(areaCount("non_local"))} active={area === "non_local"} onClick={() => setArea(area === "non_local" ? "all" : "non_local")} />
      </div>

      {/* Stage chips, then search and CSM. */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Stage">
        {STAGE_ORDER.filter((s) => s !== "completed").map((s) => {
          const n = stageCount(s);
          const on = stage === s;
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setStage(on ? "all" : s)}
              disabled={n === 0 && !on}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40",
                on ? STAGE_STYLES[s].badge : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {STAGE_STYLES[s].label}
              <span className="tabular-nums opacity-70">{n}</span>
            </button>
          );
        })}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setShown(PAGE);
            }}
            placeholder="Order no, client or location"
            className="h-9 pl-8"
            aria-label="Search pending orders"
          />
        </div>
        <Select value={csm} onValueChange={setCsm}>
          <SelectTrigger className="h-9 w-full sm:w-56" aria-label="CSM">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Every CSM</SelectItem>
            {csmOptions.map((c) => (
              <SelectItem key={c.key} value={c.key}>
                {c.name} · {c.total}
                {c.red ? ` (${c.red} late)` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {anyFilter && (
          <button
            type="button"
            onClick={clear}
            className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" aria-hidden /> Clear
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
          {rows.length === 0 ? "No open orders." : "No open order matches these filters."}
        </p>
      ) : (
        // On a phone only Order, Client, Stage and Age with the amount show, so the table fits without
        // sideways scrolling; a tap on the row opens the order (Assign is there too).
        <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
          <table className="w-full text-xs sm:min-w-[52rem]">
            <thead className="bg-muted/40 text-left text-muted-foreground">
              <tr>
                <SortTh label="Order" k="order" sort={sort} onSort={sortBy} className="pl-4 sm:pl-3" filter={cols.filter("order", "Order")} />
                <SortTh label="Client" k="client" sort={sort} onSort={sortBy} filter={cols.filter("client", "Client")} />
                <SortTh label="CSM" k="csm" sort={sort} onSort={sortBy} className="hidden sm:table-cell" filter={cols.filter("csm", "CSM")} />
                <th className="hidden px-2 py-2 font-medium sm:table-cell">Area{cols.filter("area", "Area")}</th>
                <SortTh label="Stage" k="stage" sort={sort} onSort={sortBy} filter={cols.filter("stage", "Stage")} />
                <th className="hidden px-2 py-2 font-medium sm:table-cell">Next step</th>
                <SortTh label="Amount" k="value" sort={sort} onSort={sortBy} align="right" className="hidden sm:table-cell" filter={cols.filter("value", "Amount")} />
                <SortTh label="Age" k="days" sort={sort} onSort={sortBy} align="right" filter={cols.filter("days", "Age")} />
                <th className="hidden px-3 py-2 sm:table-cell">
                  <span className="sr-only">Assign</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, shown).map((r) => {
                const { className, ...handlers } = link({ to: "/admin/orders/$id", params: { id: String(r.id) } });
                return (
                  <tr key={r.id} {...handlers} className={cn("border-t transition-colors hover:bg-muted/40", className)}>
                    <td className="whitespace-nowrap py-1.5 pl-4 pr-2 sm:pl-3">
                      <span className={cn("mr-2 inline-block h-2 w-2 rounded-full align-middle", TONE_DOT[r.tone])} aria-hidden />
                      <span className="font-mono font-semibold text-primary">{r.order_no}</span>
                    </td>
                    <td className="max-w-[7.5rem] truncate px-2 py-1.5 sm:max-w-[14rem]" title={r.locations}>
                      <ClientName name={r.client_name} />
                    </td>
                    <td className="hidden max-w-[9rem] truncate whitespace-nowrap px-2 py-1.5 sm:table-cell">{r.csm}</td>
                    <td className="hidden whitespace-nowrap px-2 py-1.5 text-muted-foreground sm:table-cell">{r.area === "local" ? "Base City" : "Out of Base City"}</td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      <span className={cn("rounded border px-1.5 py-0.5 text-[11px] font-medium", STAGE_STYLES[r.stage]?.badge)}>
                        {STAGE_STYLES[r.stage]?.label ?? r.status}
                      </span>
                    </td>
                    <td className="hidden whitespace-nowrap px-2 py-1.5 sm:table-cell">{NEXT_STEP[r.stage]}</td>
                    <td className="hidden whitespace-nowrap px-2 py-1.5 text-right tabular-nums sm:table-cell">{inr(r.value)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right" title={`Ordered ${format(new Date(r.date), "dd MMM yyyy")}`}>
                      <span className={cn("font-semibold tabular-nums", TONE_TEXT[r.tone])}>{r.days}D</span>
                      <span className="block tabular-nums sm:hidden">{formatCurrency(r.value)}</span>
                    </td>
                    <td className="hidden py-1.5 pl-2 pr-3 text-right sm:table-cell">
                      <Link
                        to="/admin/orders/$id"
                        params={{ id: String(r.id) }}
                        hash="field-work"
                        className="rounded border px-1.5 py-0.5 text-[11px] font-medium hover:bg-muted"
                        title="Open the order to assign field work"
                      >
                        Assign
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {filtered.length > shown && (
        <div className="mt-2 flex justify-center">
          <button type="button" onClick={() => setShown((n) => n + PAGE * 3)} className="rounded-md px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/5">
            Show more · {filtered.length - shown} left
          </button>
        </div>
      )}
        </>
      )}
    </section>
  );
}

/** One line for each CSM, the oldest order first. A line opens that CSM's orders in the detailed view. */
function ByCsm({ csms, onOpen }: { csms: PendingGroup[]; onOpen: (key: string) => void }) {
  const rows = csms.map((g) => ({
    key: String(g.csm_id ?? g.csm),
    csm: g.csm,
    total: g.total,
    late: g.tones.red,
    oldest: g.oldest,
    value: [...g.local, ...g.non_local].reduce((n, r) => n + r.value, 0),
  }));
  if (rows.length === 0) return <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">No open orders.</p>;
  const sum = (of: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + of(r), 0);
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const cell = "px-2 py-2.5 text-right tabular-nums sm:px-3";
  return (
    <div className="-mx-3 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
      <table className="w-full text-sm sm:text-base">
        <caption className="sr-only">Pending orders of each CSM, the oldest first</caption>
        <thead className="bg-muted/40 text-sm text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">CSM</th>
            <th scope="col" className="px-2 py-2 text-right font-medium sm:px-3">Orders</th>
            <th scope="col" className="px-2 py-2 text-right font-medium sm:px-3">Amount</th>
            <th scope="col" className="px-2 py-2 pr-3 text-right font-medium sm:px-3">Oldest</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const { className, ...handlers } = rowOpen(() => onOpen(r.key));
            return (
              <tr key={r.key} {...handlers} title={`See the orders of ${r.csm}`} className={cn("border-t transition-colors hover:bg-muted/40", className)}>
                <td className="px-3 py-2.5 font-semibold">{r.csm}</td>
                <td className={cn(cell, "font-bold text-primary")}>{r.total}</td>
                <td className={cell}>{formatCurrency(r.value)}</td>
                <td className={cn(cell, "whitespace-nowrap pr-3 font-semibold", r.late > 0 && "text-orange-700 dark:text-brand-orange")}>{days(r.oldest)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t-2 bg-muted/30 font-bold">
            <td className="px-3 py-2.5">Total</td>
            <td className={cell}>{sum((r) => r.total)}</td>
            <td className={cell}>{formatCurrency(sum((r) => r.value))}</td>
            <td className={cn(cell, "whitespace-nowrap pr-3")}>{days(Math.max(...rows.map((r) => r.oldest)))}</td>
          </tr>
        </tfoot>
      </table>
      <p className="px-3 py-2 text-[13px] text-muted-foreground">Press a CSM to see their orders. Orange means an order over 10 days old. Amounts are without tax.</p>
    </div>
  );
}

function Tile({
  label,
  value,
  sub,
  dot,
  valueClass,
  active,
  onClick,
}: {
  label: string;
  value: string;
  sub?: string;
  dot?: string;
  valueClass?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "border-primary/60 bg-primary/5" : "bg-card hover:border-primary/30",
      )}
    >
      <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        {dot && <span className={cn("h-2 w-2 rounded-full", dot)} aria-hidden />}
        {label}
      </span>
      <span className={cn("mt-0.5 block text-xl font-bold tabular-nums", valueClass)}>{value}</span>
      {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
    </button>
  );
}

function SortTh({
  label,
  k,
  sort,
  onSort,
  align,
  className,
  filter,
}: {
  label: string;
  k: SortKey;
  sort: { key: SortKey; desc: boolean };
  onSort: (k: SortKey) => void;
  align?: "right";
  className?: string;
  filter?: ReactNode;
}) {
  const on = sort.key === k;
  return (
    <th className={cn("whitespace-nowrap px-2 py-2 font-medium", align === "right" && "text-right", className)} aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button type="button" onClick={() => onSort(k)} className={cn("inline-flex items-center gap-0.5 hover:text-foreground", on && "text-foreground")}>
        {label}
        {on && (sort.desc ? <ArrowDown className="h-3 w-3" aria-hidden /> : <ArrowUp className="h-3 w-3" aria-hidden />)}
      </button>
      {filter}
    </th>
  );
}
