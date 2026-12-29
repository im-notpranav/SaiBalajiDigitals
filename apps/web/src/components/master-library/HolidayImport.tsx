import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, FileDown, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { importHolidays } from "@/api/holidays";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { exportRows } from "@/lib/export-rows";
import { friendlyError } from "@/lib/friendly-error";
import { readGrid, type Cell } from "@/lib/sheet-grid";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** 15/08/2027, 15-8-27, 2027-08-15 or 15 Aug 2027 as YYYY-MM-DD; null when it is no real date. */
function dayOf(cell: Cell | undefined): string | null {
  const s = String(cell ?? "").trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  const own = /^(\d{1,2})[\s/.-]+(\d{1,2}|[a-z]{3,9})[\s/.,-]+(\d{4}|\d{2})$/i.exec(s);
  if (!iso && !own) return null;
  const [y, m, d] = iso ? [iso[1]!, iso[2]!, iso[3]!] : [own![3]!, own![2]!, own![1]!];
  const month = /^\d/.test(m) ? Number(m) : MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1;
  const day = `${y.length === 2 ? `20${y}` : y}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(day) ? day : null;
}

interface Row {
  row: number;
  day: string | null;
  name: string;
}

/** A year's holidays from Excel: a Date column and a Holiday column, looked over before saving. */
export function HolidayImport({
  show,
  onSaved,
}: {
  show: (day: string) => string;
  onSaved: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  /** Rows that were wrong stay in the red block while they are corrected, right or not yet. */
  const [fixing, setFixing] = useState<number[]>([]);
  const all = rows ?? [];
  const problemOf = (r: Row): string | null =>
    !r.day
      ? "The date is not right."
      : r.day < "2020" || r.day >= "2100"
        ? "Check the year."
        : r.name.trim().length < 2 || r.name.trim().length > 80
          ? "Write the holiday's name."
          : all.some((x) => x.row < r.row && x.day === r.day)
            ? "This date is on the sheet twice."
            : null;
  const good = all.filter((r): r is Row & { day: string } => !problemOf(r));
  const bad = all.filter((r) => problemOf(r));
  const change = (row: number, to: Partial<Row>) =>
    setRows(all.map((r) => (r.row === row ? { ...r, ...to } : r)));
  const read = async (f: File) => {
    try {
      const grid = (await readGrid(f))[0]?.rows ?? [];
      const head = grid.findIndex((r) => r.some((c) => /^date/i.test(String(c ?? "").trim())));
      const heads = head < 0 ? [] : grid[head]!.map((c) => String(c ?? "").trim());
      const dateCol = head < 0 ? 0 : heads.findIndex((h) => /^date/i.test(h));
      const named = heads.findIndex(
        (h, i) => i !== dateCol && /holiday|name|occasion|festival/i.test(h),
      );
      const nameCol = named < 0 ? dateCol + 1 : named;
      const found = grid
        .map((r, i) => ({
          row: i + 1,
          day: dayOf(r[dateCol]),
          name: String(r[nameCol] ?? "").trim(),
          empty: !r[dateCol] && !r[nameCol],
        }))
        .slice(head + 1)
        .filter((r) => !r.empty);
      if (!found.length) toast.error("The sheet has no holidays.");
      else {
        const seen = new Set<string>();
        setFixing(
          found
            .filter((r) => {
              const wrong =
                !r.day ||
                r.day < "2020" ||
                r.day >= "2100" ||
                r.name.length < 2 ||
                r.name.length > 80 ||
                seen.has(r.day);
              if (r.day) seen.add(r.day);
              return wrong;
            })
            .map((r) => r.row),
        );
        setRows(found);
      }
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };
  const save = useMutation({
    mutationFn: () => importHolidays(good.map(({ day, name }) => ({ day, name: name.trim() }))),
    onSuccess: (r) => {
      toast.success(`${r.added} added${r.skipped ? `, ${r.skipped} already in the list` : ""}`);
      setRows(null);
      onSaved();
    },
    onError: (e) => toast.error("Not uploaded", { description: friendlyError(e) }),
  });
  return (
    <>
      <input
        ref={file}
        type="file"
        accept=".xlsx,.xls"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void read(f);
        }}
      />
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          void exportRows("holiday-list-sample.xlsx", "Holidays", [
            { Date: "15/08/2027", Holiday: "Independence Day" },
          ])
        }
      >
        <FileDown className="mr-1.5 h-4 w-4" aria-hidden /> Sample
      </Button>
      <Button type="button" variant="outline" onClick={() => file.current?.click()}>
        <Upload className="mr-1.5 h-4 w-4" aria-hidden /> Upload Excel
      </Button>
      <Dialog open={!!rows} onOpenChange={(o) => !o && setRows(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add {good.length} holidays?</DialogTitle>
            <DialogDescription>
              Check the dates. A date already in the list stays as it is.
            </DialogDescription>
          </DialogHeader>
          {all.some((r) => fixing.includes(r.row)) && (
            <section
              aria-label="Fix this"
              className="grid gap-2 rounded-xl border-2 border-destructive bg-destructive/5 p-3"
            >
              <p className="flex items-center gap-2 text-sm font-semibold text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                {bad.length
                  ? "Fix this: correct or remove each row before you add."
                  : "Every row is right now."}
              </p>
              <ul className="grid max-h-[30dvh] gap-3 overflow-y-auto p-0.5">
                {all
                  .filter((r) => fixing.includes(r.row))
                  .map((r) => (
                    <li key={r.row} className="grid gap-1.5">
                      <span className="text-sm">
                        Row {r.row}: {problemOf(r) ?? "right"}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <Input
                          type="date"
                          aria-label={`Date of row ${r.row}`}
                          className="w-40"
                          value={r.day ?? ""}
                          onChange={(e) => change(r.row, { day: e.target.value || null })}
                        />
                        <Input
                          aria-label={`Holiday of row ${r.row}`}
                          className="min-w-32 flex-1"
                          maxLength={80}
                          value={r.name}
                          onChange={(e) => change(r.row, { name: e.target.value })}
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          aria-label={`Remove row ${r.row}`}
                          onClick={() => setRows(all.filter((x) => x.row !== r.row))}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </Button>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          )}
          <ul className="max-h-[45dvh] divide-y overflow-y-auto rounded-xl border">
            {good.map((r) => (
              <li key={r.row} className="px-3 py-2 text-sm">
                <span className="block font-medium">{r.name}</span>
                <span className="text-muted-foreground">{show(r.day)}</span>
              </li>
            ))}
          </ul>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRows(null)}>
              Cancel
            </Button>
            <Button disabled={!good.length || bad.length > 0 || save.isPending} onClick={() => save.mutate()}>
              Add holidays
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
