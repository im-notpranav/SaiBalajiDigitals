import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileDown, Upload } from "lucide-react";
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

/** A year's holidays from Excel: a Date column and a Holiday column, looked over before saving. */
export function HolidayImport({
  show,
  onSaved,
}: {
  show: (day: string) => string;
  onSaved: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<{ row: number; day: string | null; name: string }[] | null>(
    null,
  );
  const good = (rows ?? []).filter(
    (r): r is { row: number; day: string; name: string } =>
      !!r.day && r.name.length >= 2 && r.name.length <= 80,
  );
  const bad = (rows ?? []).filter((r) => !good.some((g) => g.row === r.row));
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
      else setRows(found);
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };
  const save = useMutation({
    mutationFn: () => importHolidays(good.map(({ day, name }) => ({ day, name }))),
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
          {bad.length > 0 && (
            <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
              Left out, date or name not right: row {bad.map((r) => r.row).join(", ")}.
            </p>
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
            <Button disabled={!good.length || save.isPending} onClick={() => save.mutate()}>
              Add holidays
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
