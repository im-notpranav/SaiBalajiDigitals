import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, FileDown, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { saveMachineList } from "@/api/attendance";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { exportRows } from "@/lib/export-rows";
import { friendlyError } from "@/lib/friendly-error";
import { readGrid } from "@/lib/sheet-grid";
import { askConfirm } from "@/lib/title-case";

interface Row {
  row: number;
  number: string;
  name: string;
  designation: string;
}
/** As the server compares them: 0105, SBD105 and 105 are one code. */
const plain = (code: string) => code.trim().toUpperCase().replace(/^SBD(?=.)/, "").replace(/^0+(?=.)/, "");

function problemOf(r: Row, all: Row[]): string | null {
  if (!/^[A-Za-z0-9]{1,24}$/.test(r.number.trim())) return "Write the code in letters and digits only.";
  const before = all.find((x) => x.row < r.row && plain(x.number) === plain(r.number));
  if (before) return `The code is also on row ${before.row}.`;
  const name = r.name.trim();
  return name.length < 2 || name.length > 80 ? "Write the employee's name." : null;
}

/** The office's list from Excel: Code, Employee Name and Designation, looked over before saving. */
export function MachineListUpload() {
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [blank, setBlank] = useState(0);
  /** Rows that were wrong stay in the red block while they are corrected, right or not yet. */
  const [fixing, setFixing] = useState<number[]>([]);
  const all = rows ?? [];
  const bad = all.filter((r) => problemOf(r, all));
  const change = (row: number, to: Partial<Row>) => setRows(all.map((r) => (r.row === row ? { ...r, ...to } : r)));

  const read = async (f: File) => {
    try {
      const grid = (await readGrid(f, true))[0]?.rows ?? [];
      const text = (r: number, c: number) => (c < 0 ? "" : String(grid[r]?.[c] ?? "").trim().replace(/\s+/g, " "));
      const head = grid.findIndex((r) => r.some((c) => /code|number/i.test(String(c ?? ""))) && r.some((c) => /name/i.test(String(c ?? ""))));
      if (head < 0) return void toast.error("The first row needs the headings Code and Employee Name.");
      const heads = grid[head]!.map((c) => String(c ?? ""));
      const nameCol = heads.findIndex((h) => /name/i.test(h));
      const codeCol = heads.findIndex((h, i) => i !== nameCol && /code|number/i.test(h));
      const jobCol = heads.findIndex((h) => /designation|role/i.test(h));
      const found = grid.map((_, i) => ({ row: i + 1, number: text(i, codeCol), name: text(i, nameCol), designation: text(i, jobCol).slice(0, 60) })).slice(head + 1).filter((r) => r.number || r.name);
      // A code kept free for later has no name yet: nothing to save.
      const named = found.filter((r) => r.name);
      if (!named.length) return void toast.error("The sheet has no employees.");
      setBlank(found.length - named.length);
      setFixing(named.filter((r) => problemOf(r, named)).map((r) => r.row));
      setRows(named);
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };
  const save = useMutation({
    mutationFn: () => saveMachineList(all.map(({ number, name, designation }) => ({ number, name, designation }))),
    onSuccess: (r) => {
      toast.success(`${r.added} added, ${r.changed} changed`, r.unlinked ? { description: `${r.unlinked} had another name before, so their CRM link was taken off.` } : undefined);
      setRows(null);
      return qc.invalidateQueries({ queryKey: ["attendance", "machine"] });
    },
    onError: (e) => toast.error("Not uploaded", { description: friendlyError(e) }),
  });

  return (
    <div className="flex flex-wrap gap-2">
      <input
        ref={file}
        type="file"
        accept=".xlsx,.xls"
        aria-label="Employee list"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void read(f);
        }}
      />
      <Button type="button" variant="outline" onClick={() => void exportRows("machine-codes-sample.xlsx", "Employees", [{ Code: "105", "Employee Name": "Ravi Kumar", Designation: "Operator" }])}>
        <FileDown className="mr-1.5 h-4 w-4" aria-hidden /> Sample
      </Button>
      <Button type="button" variant="outline" onClick={() => file.current?.click()}>
        <Upload className="mr-1.5 h-4 w-4" aria-hidden /> Upload Excel
      </Button>
      <Dialog open={!!rows} onOpenChange={(o) => !o && setRows(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save {all.length} employees?</DialogTitle>
            <DialogDescription>
              {blank > 0 && `${blank === 1 ? "1 code has" : `${blank} codes have`} no name and will be left out. `}
              Employees saved before and not in this sheet stay as they are.
            </DialogDescription>
          </DialogHeader>
          {all.some((r) => fixing.includes(r.row)) && (
            <section aria-label="Fix this" className="grid gap-2 rounded-xl border-2 border-destructive bg-destructive/5 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                {bad.length ? "Fix this: correct or remove each row before you save." : "Every row is right now."}
              </p>
              <ul className="grid max-h-[30dvh] gap-3 overflow-y-auto p-0.5">
                {all.filter((r) => fixing.includes(r.row)).map((r) => (
                  <li key={r.row} className="grid gap-1.5">
                    <span className="text-sm">Row {r.row}: {problemOf(r, all) ?? "right"}</span>
                    <div className="flex flex-wrap gap-2">
                      <Input aria-label={`Code of row ${r.row}`} className="w-28" maxLength={24} value={r.number} onChange={(e) => change(r.row, { number: e.target.value })} />
                      <Input aria-label={`Name of row ${r.row}`} className="min-w-32 flex-1" maxLength={80} value={r.name} onChange={(e) => change(r.row, { name: e.target.value })} />
                      <Button type="button" size="icon" variant="outline" aria-label={`Remove row ${r.row}`} onClick={() => askConfirm(`Leave out row ${r.row}, ${r.name || r.number}?`) && setRows(all.filter((x) => x.row !== r.row))}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ul className="max-h-[45dvh] divide-y overflow-y-auto rounded-xl border">
            {all.map((r) => (
              <li key={r.row} className="flex gap-3 px-3 py-2 text-sm">
                <span className="w-12 shrink-0 tabular-nums text-muted-foreground">{r.number}</span>
                <span className="min-w-0"><span className="font-medium">{r.name}</span>{r.designation && <span className="text-muted-foreground"> · {r.designation}</span>}</span>
              </li>
            ))}
          </ul>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRows(null)}>Cancel</Button>
            <Button disabled={!all.length || bad.length > 0 || save.isPending} onClick={() => save.mutate()}>Save list</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
