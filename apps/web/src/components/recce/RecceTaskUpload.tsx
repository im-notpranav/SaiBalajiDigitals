import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileUp, Loader2, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  assignRecceTasks,
  downloadRecceTasksTemplate,
  fetchRecceTaskOptions,
  previewRecceTasks,
  type RecceTaskOptions,
  type RecceTaskRow,
} from "@/api/recces";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/** A row on the screen. `written` is the person named in the sheet, when nobody matched. */
type Row = RecceTaskRow & { key: number; written: string };
type Problems = Partial<Record<keyof RecceTaskRow, string>>;

const PHONE_RE = /^[+\d][\d\s-]{5,18}$/;

/** What stops a row, the same as the server checks when it is assigned. */
function problemsOf(r: Row, options: RecceTaskOptions): Problems {
  const p: Problems = {};
  if (!r.store_name.trim()) p.store_name = "Enter the store name";
  if (!r.area_name.trim()) p.area_name = "Pick the area";
  else if (!options.areas.some((a) => a.toLowerCase() === r.area_name.trim().toLowerCase()))
    p.area_name = `"${r.area_name}" is not in Locations`;
  if (r.manager_phone.trim() && !PHONE_RE.test(r.manager_phone.trim()))
    p.manager_phone = "Enter a valid phone number";
  if (!options.people.some((x) => x.id === r.paster_id))
    p.paster_id = r.written ? `"${r.written}" is not one Paster or Helper` : "Pick who does it";
  return p;
}

let nextKey = 1;
const blankRow = (): Row => ({
  key: nextKey++,
  written: "",
  store_name: "",
  area_name: "",
  address: "",
  manager_name: "",
  manager_phone: "",
  paster_id: null,
  notes: "",
});

/**
 * Giving out Recces from the owner's Excel template (owner, 2026-12-25): pick the client, upload
 * the sheet, put right on the screen whatever is wrong, then assign. Nothing reaches a Paster or
 * Helper until every row is right.
 */
export function RecceTaskUpload() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <FileUp className="mr-1.5 h-4 w-4" />
        Assign Recce
      </Button>
      {open && <AssignDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function AssignDialog({ onClose }: { onClose: () => void }) {
  const [client, setClient] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const options = useQuery({ queryKey: ["recce-task-options"], queryFn: fetchRecceTaskOptions });
  const clientId = options.data?.clients.find((c) => String(c.id) === client)?.id;
  const clientLabels = useMemo(
    () => new Map(options.data?.clients.map((c) => [String(c.id), c.label])),
    [options.data],
  );
  const people = useMemo(
    () => new Map(options.data?.people.map((p) => [String(p.id), `${p.name} (${p.username})`])),
    [options.data],
  );

  const read = useMutation({
    mutationFn: (file: File) => previewRecceTasks(clientId!, file),
    onSuccess: (found) =>
      setRows(
        found.map(({ row: _row, paster, ...r }) => ({ ...r, key: nextKey++, written: paster })),
      ),
    onError: (e) => setError(friendlyError(e)),
  });
  const assign = useMutation({
    mutationFn: () =>
      assignRecceTasks(
        clientId!,
        rows!.map(({ key: _key, written: _written, ...r }) => r),
      ),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["recces"] });
      toast.success(
        `${r.created} Recce${r.created === 1 ? "" : "s"} assigned: ${r.pasters.map((p) => `${p.name} ${p.count}`).join(", ")}.`,
      );
      onClose();
    },
    onError: (e) => setError(friendlyError(e)),
  });

  const problems = rows && options.data ? rows.map((r) => problemsOf(r, options.data)) : [];
  const wrong = problems.filter((p) => Object.keys(p).length).length;
  const change = (key: number, next: Partial<Row>) => {
    setError(null);
    setRows((list) => list!.map((r) => (r.key === key ? { ...r, ...next } : r)));
  };
  const busy = read.isPending || assign.isPending;
  // Corrections are typed work: closing with rows on the screen asks first.
  const close = () => {
    if (busy) return;
    if (rows?.length && !window.confirm("Close without assigning these Recces?")) return;
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent
        className={cn(
          "flex max-h-[92dvh] flex-col",
          rows ? "w-[calc(100vw-1rem)] max-w-[1400px] sm:max-w-[1400px]" : "max-w-lg",
        )}
      >
        <DialogHeader>
          <DialogTitle>Assign Recce</DialogTitle>
          <DialogDescription>
            {rows
              ? "Check the rows and put right whatever is marked in red. Each store then goes to its Paster or Helper."
              : "Pick the client, then upload the Recce List sheet. You can correct it here before it is assigned."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5 sm:max-w-sm">
          <Label htmlFor="rt-client">Client *</Label>
          <Combobox
            id="rt-client"
            value={client}
            onChange={(v) => setClient(clientLabels.has(v) ? v : "")}
            options={[...clientLabels.keys()]}
            labelOf={(id) => clientLabels.get(id) ?? ""}
            placeholder={options.isLoading ? "Loading..." : "Pick the client"}
            emptyText="No client by that name."
          />
        </div>

        {options.error && (
          <p className="text-sm text-destructive">{friendlyError(options.error)}</p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        {rows && options.data && (
          <div className="-mx-1 min-h-0 flex-1 overflow-auto px-1">
            <ul className="grid gap-3">
              {rows.map((r, i) => (
                <TaskCard
                  key={r.key}
                  n={i + 1}
                  row={r}
                  problems={problems[i]}
                  areas={options.data.areas}
                  people={people}
                  onChange={(next) => change(r.key, next)}
                  onRemove={() => setRows(rows.filter((x) => x.key !== r.key))}
                />
              ))}
            </ul>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => setRows([...rows, blankRow()])}
            >
              <Plus className="mr-1.5 h-4 w-4" /> Add store
            </Button>
          </div>
        )}

        <input
          ref={input}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setError(null);
            read.mutate(f);
          }}
        />
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <Button
            variant="ghost"
            onClick={() => downloadRecceTasksTemplate().catch((e) => toast.error(friendlyError(e)))}
          >
            <Download className="mr-1.5 h-4 w-4" />
            Template
          </Button>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {rows && (
              <span
                className={cn("text-sm", wrong ? "text-destructive" : "text-muted-foreground")}
                aria-live="polite"
              >
                {wrong
                  ? `${wrong} of ${rows.length} to correct`
                  : `${rows.length} store${rows.length === 1 ? "" : "s"} ready`}
              </span>
            )}
            <Button
              variant={rows ? "outline" : "default"}
              onClick={() => input.current?.click()}
              disabled={!clientId || busy}
            >
              {read.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="mr-1.5 h-4 w-4" />
              )}
              {rows ? "Choose another file" : "Choose Excel file"}
            </Button>
            {rows && (
              <Button
                onClick={() => assign.mutate()}
                disabled={!clientId || !rows.length || wrong > 0 || busy}
              >
                {assign.isPending ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Send className="mr-1.5 h-4 w-4" />
                )}
                Assign
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TaskCard({
  n,
  row: r,
  problems,
  areas,
  people,
  onChange,
  onRemove,
}: {
  n: number;
  row: Row;
  problems: Problems;
  areas: string[];
  people: Map<string, string>;
  onChange: (next: Partial<Row>) => void;
  onRemove: () => void;
}) {
  const id = (f: string) => `rt-${r.key}-${f}`;
  const text = (f: "store_name" | "manager_name" | "manager_phone" | "address" | "notes", label: string, max: number) => (
    <Field label={label} htmlFor={id(f)} problem={problems[f]}>
      <Input
        id={id(f)}
        value={r[f]}
        maxLength={max}
        type={f === "manager_phone" ? "tel" : "text"}
        aria-invalid={!!problems[f]}
        className={cn(problems[f] && "border-destructive")}
        onChange={(e) => onChange({ [f]: e.target.value })}
      />
    </Field>
  );
  return (
    <li
      className={cn(
        "rounded-lg border p-3",
        Object.keys(problems).length > 0 && "border-destructive/50 bg-destructive/5",
      )}
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold">{n}.</span>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={`Remove store ${n}`}
          onClick={onRemove}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {text("store_name", "Store Name *", 120)}
        <Field label="Area Name *" htmlFor={id("area")} problem={problems.area_name}>
          <Combobox
            id={id("area")}
            value={r.area_name}
            onChange={(v) => onChange({ area_name: v })}
            options={areas}
            placeholder="Pick the area"
            className={cn(problems.area_name && "border-destructive")}
          />
        </Field>
        {text("manager_name", "Manager Name", 80)}
        {text("manager_phone", "Contact Number", 20)}
        {text("address", "Location Details", 300)}
        <Field label="Paster or Helper *" htmlFor={id("paster")} problem={problems.paster_id}>
          <Combobox
            id={id("paster")}
            value={r.paster_id ? String(r.paster_id) : ""}
            onChange={(v) => people.has(v) && onChange({ paster_id: Number(v) })}
            options={[...people.keys()]}
            labelOf={(v) => people.get(v) ?? ""}
            placeholder="Pick who does it"
            className={cn(problems.paster_id && "border-destructive")}
          />
        </Field>
        <div className="sm:col-span-2">{text("notes", "Remarks", 1000)}</div>
      </div>
    </li>
  );
}

function Field({
  label,
  htmlFor,
  problem,
  children,
}: {
  label: string;
  htmlFor: string;
  problem?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid content-start gap-1">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {children}
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}
