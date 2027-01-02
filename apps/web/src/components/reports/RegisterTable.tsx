import { Fragment, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ColumnValues } from "@/components/common/ColumnFilter";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { Button } from "@/components/ui/button";
import { rowOpen } from "@/hooks/useRowLink";
import { isCentred } from "@/lib/centred";
import { cn } from "@/lib/utils";

/**
 * The table of every register (owner, 2026-12-28): it fits the page with no sideways scroll, each
 * column stands apart, and the text is large. A column holds up to two facts, one above the other,
 * and its heading names both with a filter for each. Where the page is narrow a row is a card.
 */
export interface RegisterColumn<T> {
  /** What the column holds, top line first. A name that is also in `filters` gets a filter. */
  heads: string[];
  /** Tells two columns with the same heading apart, and names the value where a row is a card. */
  card?: string;
  /** The heading's own colour, in a table whose columns stand in blocks. */
  headClass?: string;
  /** Share of the table's width. */
  width: number;
  align?: "right" | "center";
  /** "money" tints the column orange, "key" blue. */
  tone?: "money" | "key";
  cell: (row: T) => ReactNode;
  /** The figure for the row of totals. */
  total?: (rows: T[]) => ReactNode;
}

const PAGE = 30;
const keyOf = (c: { heads: string[]; card?: string }) => c.card ?? c.heads[0]!;
/** Serial numbers, order numbers, quantities and the like stand in the middle, in every table (owner, 2027-01-02). */
const alignOf = (c: { heads: string[]; align?: "right" | "center" }) => (isCentred(c.heads[0]!) ? "center" : c.align);
const TONE = { money: "@4xl:bg-[#ff7a00]/[0.06]", key: "@4xl:bg-[#1d6ff2]/[0.06]" };

export function RegisterTable<T>({
  rows,
  columns,
  filters,
  rowKey,
  detail,
  more,
  search,
  empty = "Nothing here for these filters.",
  yellow,
  min,
}: {
  rows: T[];
  columns: RegisterColumn<T>[];
  filters: ColumnValues<T>;
  rowKey: (row: T) => string | number;
  /** What a row shows when it is opened. */
  detail?: (row: T) => ReactNode;
  /** More words the search looks through. */
  more?: (row: T) => string;
  search: string;
  empty?: string;
  /** The owner's tax invoice sheet: a yellow heading row with red words (owner, 2027-01-02). */
  yellow?: boolean;
  /** For a sheet with more columns than a small screen holds: it keeps this width, in pixels, and scrolls. */
  min?: number;
}) {
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | number | null>(null);
  const t = useTableTools(rows, filters, { more, placeholder: search });
  const sum = columns.reduce((n, c) => n + c.width, 0);
  if (!rows.length) return <p className="py-10 text-center text-base text-muted-foreground">{empty}</p>;
  const hasTotals = columns.some((c) => c.total) && t.rows.length > 1;
  return (
    <div className="@container">
      <div className="mb-3 flex flex-wrap items-center gap-2">{t.bar}</div>
      <div className={cn(min && "@4xl:overflow-x-auto")} {...(min && { role: "region", "aria-label": "Report table", tabIndex: 0 })}>
      <table style={min ? ({ "--min": `${min}px` } as CSSProperties) : undefined} className={cn(min && "@4xl:min-w-(--min)", "block w-full text-[15px] leading-snug @4xl:table @4xl:table-fixed @4xl:border-separate @4xl:border-spacing-0 @4xl:rounded-xl @4xl:border @4xl:border-[#1d6ff2]/30")}>
        <colgroup className="hidden @4xl:table-column-group">
          {columns.map((c) => (
            <col key={keyOf(c)} style={{ width: `${(c.width / sum) * 100}%` }} />
          ))}
        </colgroup>
        <thead className={cn("z-10 hidden @4xl:table-header-group", !min && "sticky top-[calc(4rem+env(safe-area-inset-top))]")}>
          <tr>
            {columns.map((c) => (
              <th
                key={keyOf(c)}
                scope="col"
                className={cn(
                  "border-r border-white/30 bg-[#1d6ff2] px-2.5 py-2 text-left align-top text-white first:rounded-tl-xl last:rounded-tr-xl last:border-r-0",
                  yellow ? "border-[#ff0000]/20 bg-[#ffff00] text-[#e00000] [&_button:hover]:bg-black/10 [&_button:not(.bg-primary)]:text-[#e00000]" : "[&_button:hover]:bg-white/20 [&_button:not(.bg-primary)]:text-white [&_button.bg-primary]:bg-[#ff7a00]",
                  alignOf(c) === "right" && "text-right",
                  alignOf(c) === "center" && "text-center",
                  c.headClass,
                )}
              >
                {c.heads.map((h, i) => (
                  <div key={h} className={cn("flex items-start gap-0.5 leading-6", alignOf(c) === "right" && "justify-end", alignOf(c) === "center" && "justify-center", i === 0 ? "text-sm font-semibold" : "text-xs font-normal text-white/90", yellow && "font-bold text-[#e00000]")}>
                    <span>{h}</span>
                    <span className="shrink-0">{t.filter(h)}</span>
                  </div>
                ))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="grid gap-3 @4xl:table-row-group">
          {t.rows.length === 0 && <NoMatch cols={columns.length} />}
          {t.rows.slice(0, limit).map((row, n) => {
            const key = rowKey(row);
            const on = open === key;
            const { className, ...opens } = rowOpen(detail && (() => setOpen(on ? null : key)));
            return (
              <Fragment key={key}>
                <tr
                  {...opens}
                  aria-expanded={detail ? on : undefined}
                  className={cn(
                    "block overflow-hidden rounded-xl border border-[#1d6ff2]/25 bg-card @4xl:table-row @4xl:rounded-none @4xl:border-0 @4xl:bg-transparent",
                    n % 2 === 1 && "@4xl:bg-[#1d6ff2]/[0.035]",
                    "hover:bg-[#1d6ff2]/10",
                    on && "bg-[#1d6ff2]/10 @4xl:bg-[#1d6ff2]/10",
                    className,
                  )}
                >
                  {columns.map((c, i) => (
                    <td
                      key={keyOf(c)}
                      className={cn(
                        "flex items-start justify-between gap-4 border-b border-border/70 px-3 py-2 last:border-b-0",
                        "@4xl:table-cell @4xl:border-r @4xl:border-[#1d6ff2]/15 @4xl:px-2.5 @4xl:py-2.5 @4xl:align-top @4xl:last:border-b @4xl:last:border-r-0",
                        i === 0 && "bg-[#1d6ff2]/10 @4xl:bg-transparent",
                        c.tone && TONE[c.tone],
                        alignOf(c) === "right" && "@4xl:text-right",
                        alignOf(c) === "center" && "@4xl:text-center",
                      )}
                    >
                      <span className={cn("max-w-[55%] shrink-0 pt-px text-sm text-muted-foreground @4xl:hidden", i === 0 && "sr-only")}>{keyOf(c)}</span>
                      <div className={cn("min-w-0 break-words @4xl:w-full", i === 0 ? "w-full" : "text-right", !alignOf(c) && "@4xl:text-left", alignOf(c) === "center" && "@4xl:text-center", isCentred(c.heads[0]!) && "font-bold")}>
                        {i === 0 && detail ? (
                          <div className={cn("flex items-start gap-1", alignOf(c) === "center" && "@4xl:justify-center")}>
                            <ChevronDown className={cn("mt-0.5 h-4 w-4 shrink-0 text-[#1d6ff2] transition-transform", !on && "-rotate-90")} aria-hidden />
                            <div className="min-w-0">{c.cell(row)}</div>
                          </div>
                        ) : (
                          c.cell(row)
                        )}
                      </div>
                    </td>
                  ))}
                </tr>
                {on && detail && (
                  <tr className="-mt-3 block @4xl:mt-0 @4xl:table-row">
                    <td colSpan={columns.length} className="block border-l-4 border-[#ff7a00] bg-[#ff7a00]/[0.05] p-3 @4xl:table-cell @4xl:p-4">
                      {detail(row)}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
        {hasTotals && (
          <tfoot className="mt-3 block rounded-xl border border-[#ff7a00]/40 bg-[#ff7a00]/15 @4xl:table-footer-group">
            <tr className="block @4xl:table-row">
              {columns.map((c, i) => (
                <td
                  key={keyOf(c)}
                  className={cn(
                    "justify-between gap-4 px-3 py-2 font-bold tabular-nums @4xl:table-cell @4xl:border-r @4xl:border-[#ff7a00]/25 @4xl:bg-[#ff7a00]/15 @4xl:px-2.5 @4xl:py-3 @4xl:first:rounded-bl-xl @4xl:last:rounded-br-xl @4xl:last:border-r-0",
                    i === 0 || c.total ? "flex" : "hidden",
                    alignOf(c) === "right" && "@4xl:text-right",
                    alignOf(c) === "center" && "@4xl:text-center",
                  )}
                >
                  {c.total && i > 0 && <span className="text-sm font-medium @4xl:hidden">{keyOf(c)}</span>}
                  {c.total ? c.total(t.rows) : i === 0 ? `Total of ${t.rows.length.toLocaleString("en-IN")}` : null}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
      </div>
      {t.rows.length > limit && (
        <div className="mt-3 flex items-center justify-center gap-3 text-sm text-muted-foreground">
          Showing {limit} of {t.rows.length}
          <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + 100)}>
            Show 100 more
          </Button>
        </div>
      )}
    </div>
  );
}
