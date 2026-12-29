import { useState, type ReactNode } from "react";
import { format, parseISO, startOfDay, startOfMonth, subDays } from "date-fns";
import { ArrowDown, ArrowUp, ListFilter } from "lucide-react";
import { useShortClient } from "@/components/common/ClientName";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * Spreadsheet-style column filters (owner, 2026-12-22): a funnel in the column's heading lists
 * the values in it, and ticking some keeps only their rows. A date column offers ranges and days
 * passed, an amount column a lowest and a highest, and every column sorts up or down (owner,
 * 2026-12-24). Filters on several columns add up, and each list offers only what the others leave.
 */

type Text<T> = (row: T) => string | string[];
/** A date column: an ISO date or time. */
type DateColumn<T> = { date: (row: T) => string | null | undefined };
/** A column of numbers: rupees, days, or a plain count. */
type NumberColumn<T> = { number: (row: T) => number | null | undefined; unit?: "₹" | "days" };
export type Column<T> = Text<T> | DateColumn<T> | NumberColumn<T>;

/** What a row shows in each filterable column; a list where a cell holds several values. */
export type ColumnValues<T> = Record<string, Column<T>>;

interface DateRange {
  from?: string;
  to?: string;
  minDays?: string;
  maxDays?: string;
}
interface NumberRange {
  min?: string;
  max?: string;
}
type Picked = string[] | DateRange | NumberRange;

interface Option {
  value: string;
  count: number;
}

const MAX_OPTIONS = 200;
const valuesOf = (v: string | string[]) => (Array.isArray(v) ? (v.length ? v : [""]) : [v]);
const isDate = <T,>(c: Column<T>): c is DateColumn<T> => typeof c === "object" && "date" in c;
const isNumber = <T,>(c: Column<T>): c is NumberColumn<T> => typeof c === "object" && "number" in c;
const isOn = (p: Picked | undefined) => !!p && (Array.isArray(p) ? p.length > 0 : Object.values(p).some((v) => v));

/** The day a value falls on, on this device's calendar. A plain date is that day everywhere. */
const dayOf = (v: string | null | undefined): Date | null => {
  if (!v) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? parseISO(v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : startOfDay(d);
};
const iso = (d: Date) => format(d, "yyyy-MM-dd");
const daysPassed = (d: Date, today: Date) => Math.round((today.getTime() - d.getTime()) / 86_400_000);

function inDates(value: string | null | undefined, r: DateRange, today: Date): boolean {
  const d = dayOf(value);
  if (!d) return false;
  const day = iso(d);
  const days = daysPassed(d, today);
  return (!r.from || day >= r.from) && (!r.to || day <= r.to) && (!r.minDays || days >= Number(r.minDays)) && (!r.maxDays || days <= Number(r.maxDays));
}
const inNumbers = (n: number | null | undefined, r: NumberRange) => n != null && (!r.min || n >= Number(r.min)) && (!r.max || n <= Number(r.max));

/** What the search box looks through in a column. */
export const columnText = <T,>(c: Column<T>, row: T): string[] => {
  if (isDate(c)) {
    const d = dayOf(c.date(row));
    return d ? [format(d, "dd MMM yyyy"), format(d, "dd/MM/yyyy")] : [];
  }
  if (isNumber(c)) return c.number(row) == null ? [] : [String(c.number(row))];
  return valuesOf(c(row));
};

const byText = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

export function useColumnFilters<T>(rows: T[], columns: ColumnValues<T>, { sortable = true }: { sortable?: boolean } = {}) {
  const [picked, setPicked] = useState<Record<string, Picked>>({});
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null);
  const short = useShortClient();
  const today = startOfDay(new Date());
  /** Text as it reads on screen: a client goes by its short name. */
  const texts = (c: Text<T>, row: T) => valuesOf(c(row)).map((v) => short(v));

  const keys = Object.keys(picked).filter((k) => columns[k] && isOn(picked[k]));
  const passes = (row: T, skip?: string) =>
    keys.every((k) => {
      if (k === skip) return true;
      const c = columns[k]!;
      const p = picked[k]!;
      if (isDate(c)) return inDates(c.date(row), p as DateRange, today);
      if (isNumber(c)) return inNumbers(c.number(row), p as NumberRange);
      return texts(c, row).some((v) => (p as string[]).includes(v));
    });

  const optionsOf = (key: string): Option[] => {
    const c = columns[key] as Text<T>;
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (!passes(row, key)) continue;
      for (const v of new Set(texts(c, row))) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    // A ticked value stays listed even when another filter leaves none of it.
    for (const v of (picked[key] as string[] | undefined) ?? []) if (!counts.has(v)) counts.set(v, 0);
    return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => byText(a.value, b.value));
  };

  let shown = keys.length ? rows.filter((r) => passes(r)) : rows;
  const by = sort ? columns[sort.key] : undefined;
  if (sort && by) {
    const valueOf = (row: T): number | string | null => {
      if (isDate(by)) {
        const v = by.date(row);
        return v ? new Date(v).getTime() : null;
      }
      return isNumber(by) ? (by.number(row) ?? null) : texts(by, row).join(", ") || null;
    };
    const dir = sort.desc ? -1 : 1;
    // Rows with nothing in the column stay at the end either way round.
    shown = shown
      .map((row) => ({ row, v: valueOf(row) }))
      .sort((a, b) => (a.v == null || b.v == null ? Number(a.v == null) - Number(b.v == null) : dir * (typeof a.v === "number" ? a.v - (b.v as number) : byText(a.v, b.v as string))))
      .map((x) => x.row);
  }

  return {
    filtered: shown,
    /** How many columns are filtered or sorted. */
    active: keys.length + (sort && by && !keys.includes(sort.key) ? 1 : 0),
    clear: () => {
      setPicked({});
      setSort(null);
    },
    /** The funnel for one column's heading. */
    filter: (key: string, label: string): ReactNode => {
      const c = columns[key];
      if (!c) return null;
      return (
        <ColumnFilter
          label={label}
          kind={isDate(c) ? "date" : isNumber(c) ? "number" : "text"}
          unit={isNumber(c) ? c.unit : undefined}
          options={() => optionsOf(key)}
          picked={picked[key]}
          onChange={(next) => setPicked((p) => ({ ...p, [key]: next }))}
          sort={sort?.key === key ? (sort.desc ? "desc" : "asc") : null}
          onSort={sortable ? (dir) => setSort(dir ? { key, desc: dir === "desc" } : null) : undefined}
        />
      );
    },
  };
}

type Dir = "asc" | "desc";
type Kind = "text" | "date" | "number";
const SORT_LABELS: Record<Kind, Record<Dir, string>> = {
  date: { desc: "Newest first", asc: "Oldest first" },
  number: { desc: "Highest first", asc: "Lowest first" },
  text: { asc: "A to Z", desc: "Z to A" },
};

function ColumnFilter({
  label,
  kind,
  unit,
  options,
  picked,
  onChange,
  sort,
  onSort,
}: {
  label: string;
  kind: Kind;
  unit?: "₹" | "days";
  options: () => Option[];
  picked: Picked | undefined;
  onChange: (next: Picked) => void;
  sort: Dir | null;
  onSort?: (dir: Dir | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const filtered = isOn(picked);
  const on = filtered || !!sort;
  const Icon = sort && !filtered ? (sort === "asc" ? ArrowUp : ArrowDown) : ListFilter;
  const dirs: Dir[] = kind === "text" ? ["asc", "desc"] : ["desc", "asc"];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Filter ${label}${filtered ? ", on" : ""}${sort ? `, sorted ${SORT_LABELS[kind][sort].toLowerCase()}` : ""}`}
          title={`Filter ${label}`}
          className={cn(
            "ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded align-middle transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:hidden",
            on ? "bg-primary text-primary-foreground hover:bg-primary/90" : "text-muted-foreground",
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2 text-left text-sm font-normal capitalize tracking-normal text-foreground">
        {onSort && (
          <div className="mb-2 grid grid-cols-2 gap-1 border-b pb-2">
            {dirs.map((d) => (
              <Button key={d} size="sm" variant={sort === d ? "default" : "outline"} aria-pressed={sort === d} className="h-8 px-2 text-xs" onClick={() => onSort(sort === d ? null : d)}>
                {d === "asc" ? <ArrowUp className="mr-1 h-3.5 w-3.5" aria-hidden /> : <ArrowDown className="mr-1 h-3.5 w-3.5" aria-hidden />}
                {SORT_LABELS[kind][d]}
              </Button>
            ))}
          </div>
        )}
        {kind === "text" ? (
          <TextPicker label={label} options={options} picked={(picked as string[] | undefined) ?? []} onChange={onChange} />
        ) : kind === "date" ? (
          <DatePicker label={label} value={(picked as DateRange | undefined) ?? {}} onChange={onChange} />
        ) : (
          <RangeInputs
            label={label}
            title={unit === "₹" ? "Amount (₹)" : unit === "days" ? "Days" : "Between"}
            min={(picked as NumberRange | undefined)?.min}
            max={(picked as NumberRange | undefined)?.max}
            onChange={(min, max) => onChange({ min, max })}
          />
        )}
        <div className="mt-2 flex justify-between border-t pt-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={!on}
            onClick={() => {
              onChange(kind === "text" ? [] : {});
              onSort?.(null);
            }}
          >
            Clear
          </Button>
          <Button size="sm" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TextPicker({ label, options, picked, onChange }: { label: string; options: () => Option[]; picked: string[]; onChange: (next: string[]) => void }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const all = options();
  const matching = needle ? all.filter((o) => o.value.toLowerCase().includes(needle)) : all;
  const flip = (value: string) => onChange(picked.includes(value) ? picked.filter((v) => v !== value) : [...picked, value]);
  return (
    <>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${label}`} aria-label={`Search ${label}`} className="mb-1.5 h-9" />
      <div className="max-h-64 overflow-y-auto">
        {matching.length === 0 && <p className="px-2 py-3 text-center text-xs text-muted-foreground">Nothing matches.</p>}
        {matching.slice(0, MAX_OPTIONS).map((o) => (
          <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
            <Checkbox checked={picked.includes(o.value)} onCheckedChange={() => flip(o.value)} />
            <span className="min-w-0 flex-1 truncate" title={o.value}>
              {o.value || "(Blank)"}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">{o.count}</span>
          </label>
        ))}
        {matching.length > MAX_OPTIONS && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">{matching.length - MAX_OPTIONS} more. Type to narrow the list.</p>
        )}
      </div>
    </>
  );
}

function DatePicker({ label, value, onChange }: { label: string; value: DateRange; onChange: (next: DateRange) => void }) {
  const today = startOfDay(new Date());
  const presets: [string, string][] = [
    ["Today", iso(today)],
    ["Last 7 days", iso(subDays(today, 6))],
    ["Last 30 days", iso(subDays(today, 29))],
    ["This month", iso(startOfMonth(today))],
  ];
  return (
    <div className="grid gap-2">
      <div className="grid grid-cols-2 gap-1">
        {presets.map(([name, from]) => {
          const on = value.from === from && value.to === iso(today);
          return (
            <Button key={name} size="sm" variant={on ? "default" : "outline"} aria-pressed={on} className="h-8 px-2 text-xs" onClick={() => onChange(on ? {} : { from, to: iso(today) })}>
              {name}
            </Button>
          );
        })}
      </div>
      <div className="grid gap-1.5">
        {(["from", "to"] as const).map((k) => (
          <label key={k} className="grid grid-cols-[2.5rem_1fr] items-center gap-2 text-xs">
            {k === "from" ? "From" : "To"}
            <Input type="date" className="h-9" aria-label={`${label} ${k}`} value={value[k] ?? ""} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <RangeInputs label={`${label} days passed`} title="Days passed" min={value.minDays} max={value.maxDays} onChange={(minDays, maxDays) => onChange({ ...value, minDays, maxDays })} />
    </div>
  );
}

function RangeInputs({ label, title, min, max, onChange }: { label: string; title: string; min?: string; max?: string; onChange: (min: string, max: string) => void }) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs text-muted-foreground">{title}</legend>
      <div className="grid grid-cols-2 gap-1.5">
        <Input type="number" inputMode="decimal" className="h-9" placeholder="At least" aria-label={`${label}, at least`} value={min ?? ""} onChange={(e) => onChange(e.target.value, max ?? "")} />
        <Input type="number" inputMode="decimal" className="h-9" placeholder="At most" aria-label={`${label}, at most`} value={max ?? ""} onChange={(e) => onChange(min ?? "", e.target.value)} />
      </div>
    </fieldset>
  );
}

/** Shown beside a table while its columns are filtered. */
export function ClearColumnFilters({ active, onClear }: { active: number; onClear: () => void }) {
  if (!active) return null;
  return (
    <Button size="sm" variant="outline" className="h-8 rounded-full text-xs" onClick={onClear}>
      Clear {active} column {active === 1 ? "filter" : "filters"}
    </Button>
  );
}
