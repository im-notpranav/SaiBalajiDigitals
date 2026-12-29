import { askConfirm } from "@/lib/title-case";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { SheetFix } from "./useSheetFix";

/** A wrong row, as the server names it. */
export interface RowProblem {
  row: number;
  message: string;
  /** The cell to correct, counted from 0. */
  col?: number;
  client?: string;
  /** Which sheet of the file, counted from 0. */
  tab?: number;
}

/** Drawn at once; the rest follow as these are corrected. */
const SHOWN = 25;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** One cell: typed freely, and written to the sheet on leaving it. */
function CellInput({ id, value, problem, onCommit, onEnter }: { id: string; value: string; problem?: string; onCommit: (v: string) => void; onEnter: () => void }) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  const commit = () => {
    if (typed !== value) onCommit(typed);
  };
  return (
    <>
      <Input
        id={id}
        value={typed}
        autoComplete="off"
        aria-invalid={!!problem}
        aria-describedby={problem ? `${id}-problem` : undefined}
        className={cn("h-9 bg-background", problem && "border-destructive focus-visible:ring-destructive")}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          // The block may sit inside a form, which must not be sent from here.
          e.preventDefault();
          commit();
          onEnter();
        }}
      />
      {problem && (
        <p id={`${id}-problem`} className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </>
  );
}

/**
 * The red block of every upload (owner, 2026-12-25): the rows left out, each to be corrected in
 * place or removed. What it holds back cannot be submitted until it is empty.
 */
export function FixThis({
  fix,
  problems,
  wrongRows,
  headerRow = 1,
  hide = [],
  blocks,
  onCheck,
  checking,
  className,
}: {
  fix: SheetFix;
  problems: RowProblem[];
  /** All wrong rows, when the server lists only the first ones. */
  wrongRows?: number;
  /** The row of the headings, for each sheet when they differ. */
  headerRow?: number | ((tab: number) => number);
  /** Headings the system works out itself, in lower case. */
  hide?: string[];
  /** What waits, in words. */
  blocks: ReactNode;
  onCheck: () => void;
  checking: boolean;
  className?: string;
}) {
  const top = useRef<HTMLElement>(null);
  const groups = new Map<string, { tab: number; row: number; list: RowProblem[] }>();
  for (const p of problems) {
    const tab = p.tab ?? 0;
    const key = `${tab}:${p.row}`;
    const g = groups.get(key) ?? { tab, row: p.row, list: [] };
    g.list.push(p);
    groups.set(key, g);
  }
  const rows = [...groups.values()];
  const total = Math.max(wrongRows ?? 0, rows.length);
  const shown = rows.length > 0;
  // Brought into view when it first appears, so nobody wonders why submitting is off.
  useEffect(() => {
    if (shown) top.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [shown]);
  if (!shown || !fix.sheets) return null;

  const several = fix.sheets.length > 1 && new Set(rows.map((r) => r.tab)).size > 1;
  return (
    <section ref={top} aria-label="Fix this" className={cn("overflow-hidden rounded-xl border-2 border-destructive bg-destructive/5 text-left", className)}>
      <div className="flex flex-col gap-3 bg-destructive/10 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 font-semibold text-destructive">
            <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden /> Fix this: {plural(total, "row")} left out
          </h3>
          <p className="mt-1 text-sm">{blocks}</p>
          <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
            {fix.saved === "yes" && "Saved in Drafts, so you can close this and finish later."}
            {fix.saved === "failed" && <span className="font-medium text-destructive">This could not be saved in Drafts. Finish it before you close the page.</span>}
          </p>
          {fix.passwordsRemoved && <p className="mt-1 text-xs font-medium text-destructive">Passwords are not kept in Drafts. Upload the file again to set them, or type them in the rows below.</p>}
        </div>
        <Button type="button" variant="destructive" size="sm" className="shrink-0" onClick={onCheck} disabled={checking}>
          {checking ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden />}
          Check again
        </Button>
      </div>
      <ul className="max-h-[60vh] divide-y divide-destructive/20 overflow-y-auto">
        {rows.slice(0, SHOWN).map(({ tab, row, list }) => {
          const sheet = fix.sheets![tab];
          const heads = sheet?.rows[(typeof headerRow === "function" ? headerRow(tab) : headerRow) - 1] ?? [];
          const cells = sheet?.rows[row - 1] ?? [];
          const where = `${several ? `${sheet?.name}, row` : "Row"} ${row}`;
          const loose = list.filter((p) => p.col === undefined || !String(heads[p.col] ?? "").trim());
          return (
            <li key={`${tab}:${row}`} className="p-4">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <span className="font-semibold">{where}</span>
                  {loose.map((p, i) => (
                    <p key={i} className="text-destructive">{p.message}</p>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 shrink-0 text-destructive"
                  disabled={checking}
                  onClick={() => {
                    if (!askConfirm(`Remove ${where.toLowerCase()} from this upload? It will not be submitted.`)) return;
                    fix.clearRows((_, n) => n === row, tab);
                    onCheck();
                  }}
                >
                  <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Remove
                </Button>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3">
                {heads.map((h, c) => {
                  const name = String(h ?? "").trim();
                  if (!name || hide.includes(name.toLowerCase())) return null;
                  const id = `fix-${tab}-${row}-${c}`;
                  return (
                    <div key={c} className="grid content-start gap-1">
                      <Label htmlFor={id} className="text-xs text-muted-foreground">{name}</Label>
                      <CellInput
                        id={id}
                        value={String(cells[c] ?? "")}
                        problem={list.filter((p) => p.col === c).map((p) => p.message).join(" ") || undefined}
                        onCommit={(v) => fix.setCell(row, c, v, tab)}
                        onEnter={onCheck}
                      />
                    </div>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
      {total > Math.min(rows.length, SHOWN) && (
        <p className="border-t border-destructive/20 px-4 py-2 text-xs text-muted-foreground">
          {plural(total - Math.min(rows.length, SHOWN), "more row")} to fix. They show here once these are right.
        </p>
      )}
    </section>
  );
}
