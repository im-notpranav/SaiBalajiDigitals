import { askConfirm } from "@/lib/title-case";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Download,
  FileUp,
  Loader2,
  Pencil,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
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
  cancelRecceTask,
  changeRecceTask,
  downloadRecceTasksTemplate,
  fetchClientStores,
  fetchRecceTaskOptions,
  previewRecceTasks,
  type RecceClientStore,
  type RecceRow,
  type RecceTaskOptions,
  type RecceTaskRow,
} from "@/api/recces";
import { todayIST } from "@/api/allocation";
import { friendlyError } from "@/lib/friendly-error";
import { Corrections } from "./RecceTaskBits";
import { cn } from "@/lib/utils";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";

/** A row on the screen. `written` is the person named in the sheet, when nobody matched. */
type Row = RecceTaskRow & { key: number; written: string };
type Problems = Partial<Record<keyof RecceTaskRow, string>>;

const PHONE_RE = /^[+\d][\d\s-]{5,18}$/;

/**
 * What stops a row, the same as the server checks when it is assigned. `kept` is the date and
 * media a Recce being corrected already has, which may stay.
 */
function problemsOf(
  r: Row,
  options: RecceTaskOptions,
  kept?: Pick<RecceRow, "due_date" | "planned_media">,
): Problems {
  const p: Problems = {};
  if (!r.store_name.trim()) p.store_name = "Enter the store name";
  if (!r.area_name.trim()) p.area_name = "Pick the area";
  else if (!options.areas.some((a) => a.toLowerCase() === r.area_name.trim().toLowerCase()))
    p.area_name = `"${r.area_name}" is not in Locations`;
  if (r.manager_phone.trim() && !PHONE_RE.test(r.manager_phone.trim()))
    p.manager_phone = "Enter a valid phone number";
  if (r.due_date && r.due_date !== kept?.due_date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.due_date)) p.due_date = `"${r.due_date}" is not a date`;
    else if (r.due_date < todayIST()) p.due_date = "This date has passed";
  }
  const unknown = r.planned_media.find(
    (m) => !options.media.includes(m) && !kept?.planned_media.includes(m),
  );
  if (unknown) p.planned_media = `"${unknown}" is not in the media list`;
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
  due_date: "",
  planned_media: [],
});

/** What the Paster will miss at the store. It does not stop the Recce (owner, 2026-12-27). */
const missing = (r: Row) =>
  [
    !r.manager_phone.trim() && "No contact number: the Paster cannot call the manager.",
    !r.address.trim() && "No location: the map can only search for the store and area name.",
  ].filter((x): x is string => !!x);

/**
 * Giving out Recces: pick the client, then type the stores here (owner, 2026-12-27) or upload the
 * owner's Excel template (2026-12-25), put right whatever is wrong, and assign. Nothing reaches a
 * Paster or Helper until every row is right.
 */
export function RecceTaskUpload() {
  const [open, setOpen] = useState(false);
  // One opened from Drafts shows by itself, once.
  const saved = useSavedFix("RECCE");
  const [doneFix, setDoneFix] = useState(0);
  useEffect(() => {
    if (saved) setOpen(true);
  }, [saved]);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <FileUp className="mr-1.5 h-4 w-4" />
        Assign Recce
      </Button>
      {open && (
        <AssignDialog
          saved={saved && saved.id !== doneFix ? saved : null}
          onClose={() => {
            setDoneFix(saved?.id ?? 0);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function AssignDialog({ saved, onClose }: { saved: FullUploadFix | null; onClose: () => void }) {
  const context = saved?.data.context as { client?: string; rows?: Row[] } | undefined;
  const [client, setClient] = useState(context?.client ?? "");
  const [rows, setRows] = useState<Row[] | null>(
    () => context?.rows?.map((r) => ({ ...blankRow(), ...r, key: nextKey++ })) ?? null,
  );
  /** Typed on the screen, not from a sheet: problems show once Assign is tapped. */
  const [typed, setTyped] = useState(false);
  const [tried, setTried] = useState(false);
  const [fileName, setFileName] = useState(saved?.file_name ?? "Recce List.xlsx");
  const fix = useSheetFix("RECCE");
  const resumed = useRef(false);
  useEffect(() => {
    if (!saved || resumed.current) return;
    resumed.current = true;
    void fix.resume(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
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

  const earlier = useQuery({
    queryKey: ["recce-client-stores", clientId],
    queryFn: () => fetchClientStores(clientId!),
    enabled: !!clientId,
  });

  const read = useMutation({
    mutationFn: (file: File) => previewRecceTasks(clientId!, file),
    onSuccess: (found) => {
      setTyped(false);
      setRows(
        found.map(({ row: _row, paster, ...r }) => ({ ...r, key: nextKey++, written: paster })),
      );
    },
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
      void fix.finish();
      onClose();
    },
    onError: (e) => setError(friendlyError(e)),
  });

  const quiet = typed && !tried;
  const problems = rows && options.data ? rows.map((r) => problemsOf(r, options.data)) : [];
  const wrong = problems.filter((p) => Object.keys(p).length).length;
  // Said beside Assign too: on a long list the note under a store is out of sight.
  const gappy = rows?.filter((r) => r.store_name.trim() && missing(r).length).length ?? 0;
  const change = (key: number, next: Partial<Row>) => {
    setError(null);
    setRows((list) => list!.map((r) => (r.key === key ? { ...r, ...next } : r)));
  };
  const ready = !!options.data;
  // Kept in Drafts from the first wrong row, and after every correction.
  useEffect(() => {
    if (rows && ready && !typed && resumed.current === !!saved)
      fix.keep(fileName, wrong, { client, rows });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, wrong, client, ready, typed]);
  const busy = read.isPending || assign.isPending;
  // Corrections are typed work: closing asks first, unless they are kept in Drafts.
  const close = () => {
    if (busy) return;
    if (fix.saved === "yes") toast.info("Kept in Drafts. Open it there to finish.");
    else if (rows?.length && !askConfirm("Close without assigning these Recces?")) return;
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
              ? typed
                ? "Fill in each store. It goes to its Paster or Helper with these details."
                : "Check the rows and put right whatever is marked in red. Each store then goes to its Paster or Helper."
              : "Pick the client, then type the stores here or upload the Recce List sheet. The Paster or Helper gets everything you fill in."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5 sm:max-w-sm">
          <Label htmlFor="rt-client">Client *</Label>
          <Combobox
            listOnly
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

        {wrong > 0 && !quiet && (
          <div
            role="status"
            className="rounded-xl border-2 border-destructive bg-destructive/10 p-3 text-sm"
          >
            <p className="flex items-center gap-2 font-semibold text-destructive">
              <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden /> Fix this: {wrong} of{" "}
              {rows!.length} stores
            </p>
            <p className="mt-1">
              Nothing can be assigned until every store in red is corrected or removed.
              {fix.saved === "yes" && " Saved in Drafts, so you can close this and finish later."}
            </p>
            {fix.saved === "failed" && (
              <p className="mt-1 font-medium text-destructive">
                This could not be saved in Drafts. Finish it before you close the page.
              </p>
            )}
          </div>
        )}

        {rows && options.data && (
          <div className="-mx-1 min-h-0 flex-1 overflow-auto px-1">
            <ul className="grid gap-3">
              {rows.map((r, i) => (
                <TaskCard
                  key={r.key}
                  n={i + 1}
                  row={r}
                  problems={quiet ? {} : problems[i]}
                  options={options.data}
                  people={people}
                  stores={earlier.data?.stores ?? []}
                  onChange={(next) => change(r.key, next)}
                  onRemove={() =>
                    askConfirm(
                      `Remove store ${i + 1}${r.store_name ? ` (${r.store_name})` : ""} from this upload?`,
                    ) && setRows(rows.filter((x) => x.key !== r.key))
                  }
                />
              ))}
            </ul>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                // Most often the same person and day as the store above.
                const last = rows.at(-1);
                setRows([
                  ...rows,
                  {
                    ...blankRow(),
                    paster_id: last?.paster_id ?? null,
                    due_date: last?.due_date ?? "",
                  },
                ]);
              }}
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
            // A new file takes the place of the one before.
            void fix.finish();
            setFileName(f.name);
            read.mutate(f);
          }}
        />
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <Button
            variant="ghost"
            disabled={!clientId}
            title={
              clientId ? undefined : "Pick the client first: its name is filled in on the sheet"
            }
            onClick={() =>
              downloadRecceTasksTemplate(clientId!).catch((e) => toast.error(friendlyError(e)))
            }
          >
            <Download className="mr-1.5 h-4 w-4" />
            Template
          </Button>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {gappy > 0 && (
              <span className="text-sm text-amber-700 dark:text-amber-400" aria-live="polite">
                {gappy} without a phone or location
              </span>
            )}
            {rows && (
              <span
                className={cn(
                  "text-sm",
                  wrong && !quiet ? "text-destructive" : "text-muted-foreground",
                )}
                aria-live="polite"
              >
                {quiet
                  ? `${rows.length} store${rows.length === 1 ? "" : "s"}`
                  : wrong
                    ? `${wrong} of ${rows.length} to correct`
                    : `${rows.length} store${rows.length === 1 ? "" : "s"} ready`}
              </span>
            )}
            {!rows && (
              <Button
                disabled={!clientId || !ready || busy}
                onClick={() => {
                  setError(null);
                  setTyped(true);
                  setTried(false);
                  setRows([blankRow()]);
                }}
              >
                <Pencil className="mr-1.5 h-4 w-4" /> Type the stores
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => input.current?.click()}
              disabled={!clientId || busy}
            >
              {read.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="mr-1.5 h-4 w-4" />
              )}
              {rows && !typed ? "Choose another file" : "Choose Excel file"}
            </Button>
            {rows && (
              <Button
                onClick={() => (wrong ? setTried(true) : assign.mutate())}
                disabled={!clientId || !rows.length || (wrong > 0 && !quiet) || busy}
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
  options,
  people,
  stores,
  onChange,
  onRemove,
}: {
  /** Its number in the list; not given for one corrected by itself. */
  n?: number;
  row: Row;
  problems: Problems;
  options: RecceTaskOptions;
  people: Map<string, string>;
  /** The client's stores from earlier Recces. */
  stores: RecceClientStore[];
  onChange: (next: Partial<Row>) => void;
  onRemove?: () => void;
}) {
  const byKey = useMemo(() => new Map(stores.map((s, i) => [String(i), s])), [stores]);
  const gaps = missing(r);
  const id = (f: string) => `rt-${r.key}-${f}`;
  const text = (
    f: "store_name" | "manager_name" | "manager_phone" | "address" | "notes",
    label: string,
    max: number,
  ) => (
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
        "list-none rounded-lg border p-3",
        Object.keys(problems).length > 0 && "border-destructive/50 bg-destructive/5",
      )}
    >
      <div className="mb-2 flex items-center gap-2">
        {n && <span className="text-sm font-semibold">{n}.</span>}
        {stores.length > 0 && (
          <Combobox
            listOnly
            id={id("earlier")}
            value=""
            onChange={(v) => {
              const s = byKey.get(v);
              if (s) onChange(s);
            }}
            options={[...byKey.keys()]}
            labelOf={(v) => {
              const s = byKey.get(v);
              return s ? [s.store_name, s.area_name].filter(Boolean).join(", ") : v;
            }}
            placeholder="Fill from an earlier store"
            emptyText="No earlier store by that name."
            className="h-8 w-60 max-w-full text-xs"
          />
        )}
        {onRemove && (
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto h-8 w-8 shrink-0"
            aria-label={`Remove store ${n}`}
            onClick={onRemove}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {text("store_name", "Store Name *", 120)}
        <Field label="Area Name *" htmlFor={id("area")} problem={problems.area_name}>
          <Combobox
            listOnly
            id={id("area")}
            value={r.area_name}
            onChange={(v) => onChange({ area_name: v })}
            options={options.areas}
            placeholder="Pick the area"
            className={cn(problems.area_name && "border-destructive")}
          />
        </Field>
        {text("manager_name", "Manager Name", 80)}
        {text("manager_phone", "Contact Number", 20)}
        {text("address", "Address or Google Maps link", 300)}
        <Field label="Paster or Helper *" htmlFor={id("paster")} problem={problems.paster_id}>
          <Combobox
            listOnly
            id={id("paster")}
            value={r.paster_id ? String(r.paster_id) : ""}
            onChange={(v) => people.has(v) && onChange({ paster_id: Number(v) })}
            options={[...people.keys()]}
            labelOf={(v) => people.get(v) ?? ""}
            placeholder="Pick who does it"
            className={cn(problems.paster_id && "border-destructive")}
          />
        </Field>
        <Field label="Recce Date" htmlFor={id("due")} problem={problems.due_date}>
          <Input
            id={id("due")}
            type="date"
            min={todayIST()}
            value={r.due_date}
            aria-invalid={!!problems.due_date}
            className={cn(problems.due_date && "border-destructive")}
            onChange={(e) => onChange({ due_date: e.target.value })}
          />
        </Field>
        {text("notes", "Remarks", 1000)}
        <div className="sm:col-span-2 lg:col-span-4">
          <Field label="Media to measure" htmlFor={id("media")} problem={problems.planned_media}>
            <div className="flex flex-wrap items-center gap-2">
              {r.planned_media.map((m) => (
                <span
                  key={m}
                  className={cn(
                    "inline-flex min-h-8 items-center gap-1 rounded-md border bg-muted/50 pl-2.5 text-sm",
                    problems.planned_media &&
                      !options.media.includes(m) &&
                      "border-destructive text-destructive",
                  )}
                >
                  {m}
                  <button
                    type="button"
                    className="p-1.5 text-muted-foreground hover:text-foreground"
                    aria-label={`Remove ${m}`}
                    onClick={() =>
                      onChange({ planned_media: r.planned_media.filter((x) => x !== m) })
                    }
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
              <Combobox
                listOnly
                id={id("media")}
                value=""
                onChange={(v) =>
                  options.media.includes(v) &&
                  !r.planned_media.includes(v) &&
                  onChange({ planned_media: [...r.planned_media, v] })
                }
                options={options.media.filter((m) => !r.planned_media.includes(m))}
                placeholder="Add media (optional)"
                emptyText="No media by that name."
                className="h-8 w-60 max-w-full text-xs"
              />
            </div>
          </Field>
        </div>
      </div>
      {r.store_name.trim() && gaps.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
          {gaps.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
      )}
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

/**
 * One Recce given out and not submitted yet: correct it, give it to someone else, or cancel it
 * (owner, 2026-12-27). The Paster or Helper is told.
 */
export function EditTaskDialog({ recce, onClose }: { recce: RecceRow; onClose: () => void }) {
  const qc = useQueryClient();
  const options = useQuery({ queryKey: ["recce-task-options"], queryFn: fetchRecceTaskOptions });
  const [row, setRow] = useState<Row>(() => ({
    key: nextKey++,
    written: "",
    store_name: recce.store_name,
    area_name: recce.area_name,
    address: recce.address ?? "",
    manager_name: recce.manager_name ?? "",
    manager_phone: recce.manager_phone ?? "",
    paster_id: recce.creator.id,
    notes: recce.notes ?? "",
    due_date: recce.due_date ?? "",
    planned_media: recce.planned_media,
  }));
  const [cancelling, setCancelling] = useState(false);
  const people = useMemo(
    () => new Map(options.data?.people.map((p) => [String(p.id), `${p.name} (${p.username})`])),
    [options.data],
  );
  const done = (message: string) => {
    toast.success(message);
    qc.invalidateQueries({ queryKey: ["recces"] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const { key: _key, written: _written, ...body } = row;
      return changeRecceTask(recce.id, body);
    },
    onSuccess: () =>
      done(
        row.paster_id === recce.creator.id
          ? "Recce details saved."
          : "Recce given to the new person.",
      ),
    onError: (e) => toast.error(friendlyError(e)),
  });
  const cancel = useMutation({
    mutationFn: () => cancelRecceTask(recce.id),
    onSuccess: () => done("Recce cancelled."),
    onError: (e) => toast.error(friendlyError(e)),
  });
  const problems = options.data ? problemsOf(row, options.data, recce) : {};
  const busy = save.isPending || cancel.isPending;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[92dvh] max-w-3xl flex-col">
        <DialogHeader>
          <DialogTitle>Change Recce</DialogTitle>
          <DialogDescription>
            {recce.client_label}, with {recce.creator.name}. They are told about the change.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 space-y-3 overflow-auto px-1">
          <Corrections changes={recce.changes} />
          {options.error && (
            <p className="text-sm text-destructive">{friendlyError(options.error)}</p>
          )}
          {options.data && (
            <TaskCard
              row={row}
              problems={problems}
              options={options.data}
              people={people}
              stores={[]}
              onChange={(next) => setRow((r) => ({ ...r, ...next }))}
            />
          )}
          {cancelling && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
            >
              <p className="font-medium">Cancel this Recce for good?</p>
              <p className="mt-0.5 text-muted-foreground">
                It leaves {recce.creator.name}&rsquo;s list. Any photos and measurements already
                added
                {recce.works ? ` (${recce.works} so far)` : ""} are deleted.
              </p>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setCancelling(false)}
                >
                  Keep it
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => cancel.mutate()}
                >
                  {cancel.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Cancel Recce
                </Button>
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            variant="ghost"
            className="text-destructive"
            disabled={busy || cancelling}
            onClick={() => setCancelling(true)}
          >
            <Trash2 className="mr-1.5 h-4 w-4" /> Cancel Recce
          </Button>
          <Button
            disabled={!options.data || busy || Object.keys(problems).length > 0}
            onClick={() => save.mutate()}
          >
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
