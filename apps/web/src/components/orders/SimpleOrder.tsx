import { useMemo, useState, type ReactNode } from "react";
import { Rows3, Store } from "lucide-react";
import type { OrderItem, OrderStore } from "@sb-oms/shared-types";
import { TableSearch } from "@/components/common/TableTools";
import { Button } from "@/components/ui/button";
import type { OrderView } from "@/lib/use-order-view";
import { cn } from "@/lib/utils";

const PAGE = 200;

/** S01, S02: how a store is named across the order. */
export const storeNo = (s: Pick<OrderStore, "s_no">) => `S${String(s.s_no).padStart(2, "0")}`;

/** Simple or Detailed, beside the search inside an order. */
export function OrderViewToggle({ value, onChange }: { value: OrderView; onChange: (v: OrderView) => void }) {
  return (
    <div className="inline-flex shrink-0 rounded-lg border bg-muted/40 p-0.5" role="group" aria-label="How to show this order">
      {(
        [
          { key: "simple", label: "Simple View", icon: Rows3, hint: "Every line in one table" },
          { key: "detailed", label: "Detailed View", icon: Store, hint: "Store by store" },
        ] as const
      ).map(({ key, label, icon: Icon, hint }) => (
        <button
          key={key}
          type="button"
          title={hint}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === key ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
        </button>
      ))}
    </div>
  );
}

/** The whole order in one table, so nobody has to open store after store (owner, 2026-12-23). */
export function SimpleOrder<T extends Pick<OrderItem, "s_no" | "media" | "width_inches" | "height_inches"> & { po_number?: string | null }>({
  items,
  storeOf,
  toggle,
  table,
  asGiven = false,
}: {
  items: T[];
  storeOf: (item: T) => (Pick<OrderStore, "s_no" | "store_name" | "location"> & { po_number?: string | null }) | undefined;
  toggle: ReactNode;
  table: (rows: T[]) => ReactNode;
  /** Lines of many orders, already sorted and searched by the page (an operator's queue). */
  asGiven?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const found = useMemo(() => {
    if (asGiven) return items;
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sorted = [...items].sort((a, b) => (storeOf(a)?.s_no ?? 0) - (storeOf(b)?.s_no ?? 0) || (a.s_no ?? 0) - (b.s_no ?? 0));
    if (!terms.length) return sorted;
    return sorted.filter((i) => {
      const s = storeOf(i);
      const text = `${s ? `${storeNo(s)} ${s.store_name} ${s.location} ${s.po_number ?? ""}` : ""} ${i.media} ${i.po_number ?? ""} ${i.width_inches}x${i.height_inches}`.toLowerCase();
      return terms.every((t) => text.includes(t));
    });
    // storeOf reads the same order as items, so it changes only with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, query, asGiven]);
  const shown = found.slice(0, limit);

  return (
    <div className="border-t">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:px-4">
        {!asGiven && (
          <TableSearch
            value={query}
            onChange={(v) => {
              setQuery(v);
              setLimit(PAGE);
            }}
            placeholder="Search store, area, PO or item"
            className="max-w-xs"
          />
        )}
        {toggle}
        <span className="text-xs tabular-nums text-muted-foreground sm:ml-auto">
          {found.length} {found.length === 1 ? "line" : "lines"}
        </span>
      </div>
      <div className="px-3 pb-2 sm:px-4">
        {shown.length ? table(shown) : <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No line matches.</p>}
      </div>
      {found.length > shown.length && (
        <div className="pb-4 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
            Show {Math.min(PAGE, found.length - shown.length)} more of {found.length - shown.length} lines
          </Button>
        </div>
      )}
    </div>
  );
}
