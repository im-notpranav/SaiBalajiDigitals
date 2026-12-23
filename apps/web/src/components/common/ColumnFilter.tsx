import { useState, type ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * Spreadsheet-style column filters (owner, 2026-12-22): a funnel in the column's heading lists
 * the values in it, and ticking some keeps only their rows. Filters on several columns add up,
 * and each list offers only what the other filters leave.
 */

/** What a row shows in each filterable column; a list where a cell holds several values. */
export type ColumnValues<T> = Record<string, (row: T) => string | string[]>;

interface Option {
  value: string;
  count: number;
}

const MAX_OPTIONS = 200;
const valuesOf = (v: string | string[]) => (Array.isArray(v) ? (v.length ? v : [""]) : [v]);

export function useColumnFilters<T>(rows: T[], columns: ColumnValues<T>) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const keys = Object.keys(picked).filter((k) => columns[k] && picked[k]!.length > 0);
  const passes = (row: T, skip?: string) =>
    keys.every((k) => k === skip || valuesOf(columns[k]!(row)).some((v) => picked[k]!.includes(v)));

  const optionsOf = (key: string): Option[] => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (!passes(row, key)) continue;
      for (const v of new Set(valuesOf(columns[key]!(row)))) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    // A ticked value stays listed even when another filter leaves none of it.
    for (const v of picked[key] ?? []) if (!counts.has(v)) counts.set(v, 0);
    return [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => a.value.localeCompare(b.value, "en", { numeric: true, sensitivity: "base" }));
  };

  return {
    filtered: keys.length ? rows.filter((r) => passes(r)) : rows,
    /** How many columns are filtered. */
    active: keys.length,
    clear: () => setPicked({}),
    /** The funnel for one column's heading. */
    filter: (key: string, label: string): ReactNode => (
      <ColumnFilter
        label={label}
        options={() => optionsOf(key)}
        picked={picked[key] ?? []}
        onChange={(next) => setPicked((p) => ({ ...p, [key]: next }))}
      />
    ),
  };
}

function ColumnFilter({
  label,
  options,
  picked,
  onChange,
}: {
  label: string;
  options: () => Option[];
  picked: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const all = open ? options() : [];
  const matching = needle ? all.filter((o) => o.value.toLowerCase().includes(needle)) : all;
  const on = picked.length > 0;
  const flip = (value: string) => onChange(picked.includes(value) ? picked.filter((v) => v !== value) : [...picked, value]);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={on ? `Filter ${label}, ${picked.length} picked` : `Filter ${label}`}
          title={`Filter ${label}`}
          className={cn(
            "ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded align-middle transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:hidden",
            on ? "bg-primary text-primary-foreground hover:bg-primary/90" : "text-muted-foreground",
          )}
        >
          <ListFilter className="h-3.5 w-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2 text-sm font-normal normal-case tracking-normal">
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
        <div className="mt-1.5 flex justify-between border-t pt-1.5">
          <Button size="sm" variant="ghost" disabled={!on} onClick={() => onChange([])}>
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

/** Shown beside a table while its columns are filtered. */
export function ClearColumnFilters({ active, onClear }: { active: number; onClear: () => void }) {
  if (!active) return null;
  return (
    <Button size="sm" variant="outline" className="h-8 rounded-full text-xs" onClick={onClear}>
      Clear {active} column {active === 1 ? "filter" : "filters"}
    </Button>
  );
}
