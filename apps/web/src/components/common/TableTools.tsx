import { useMemo, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ClearColumnFilters, columnText, useColumnFilters, type ColumnValues } from "@/components/common/ColumnFilter";
import { useShortClient } from "@/components/common/ClientName";
import { cn } from "@/lib/utils";

/** The search box used above every table. */
export function TableSearch({
  value,
  onChange,
  placeholder = "Search",
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-full max-w-sm print:hidden", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="h-9 pl-9 pr-9" />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear the search"
          className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** The row shown when a search or a filter leaves nothing. */
export function NoMatch({ cols }: { cols: number }) {
  return (
    <tr>
      <td colSpan={cols} className="p-8 text-center text-sm text-muted-foreground">
        Nothing matches. Clear the search or a filter.
      </td>
    </tr>
  );
}

/**
 * Search and column filters for a table whose rows are already in the browser (owner, 2026-12-22:
 * every table has both). `columns` names what each filterable column shows; the search looks
 * through those columns too, and through `more`. A client is found by full or short name.
 *
 *   const t = useTableTools(rows, {
 *     Client: (r) => r.client_name,
 *     Date: { date: (r) => r.created_at },
 *     Amount: { number: (r) => r.amount, unit: "₹" },
 *   });
 *   {t.bar}  <th>Order {t.filter("Order")}</th>  {t.rows.map(…)}
 */
export function useTableTools<T>(
  all: T[] | undefined,
  columns: ColumnValues<T>,
  { more, placeholder, label }: { more?: (row: T) => string; placeholder?: string; label?: string } = {},
) {
  const [query, setQuery] = useState("");
  const short = useShortClient();
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const source = useMemo(() => all ?? [], [all]);
  const found = terms.length
    ? source.filter((row) => {
        const cells = Object.values(columns).flatMap((c) => columnText(c, row));
        const text = [...cells, ...cells.map((c) => short(c)), more?.(row) ?? ""].join(" ").toLowerCase();
        return terms.every((t) => text.includes(t));
      })
    : source;
  const f = useColumnFilters(found, columns);
  const narrowed = terms.length > 0 || f.active > 0;

  return {
    rows: f.filtered,
    /** True while a search or a filter is on, for the "nothing matches" wording. */
    narrowed,
    filter: (key: string): ReactNode => f.filter(key, key),
    /** Fills the search box, for a link to one row. */
    search: setQuery,
    /** For a page with a search box of its own: only the button that clears the column filters. */
    clearFilters: <ClearColumnFilters active={f.active} onClear={f.clear} />,
    bar: (
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <TableSearch value={query} onChange={setQuery} placeholder={placeholder ?? `Search ${label ?? "this table"}`} />
        <ClearColumnFilters active={f.active} onClear={f.clear} />
        {narrowed && (
          <span className="text-xs tabular-nums text-muted-foreground" role="status">
            {f.filtered.length} of {source.length}
          </span>
        )}
      </div>
    ),
  };
}
