import { useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { BellRing, CalendarClock, Check, ChevronDown, Pencil, Plus, RotateCcw, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { deleteEntry, markRow, saveOrderWork, saveRowRemark, updateEntry, type Entry, type Sheet, type WorkRow } from "@/api/daySheets";
import { NameText } from "@/components/common/NameText";
import { useShortClient } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { AgingBadge } from "@/components/dashboard/DashboardBits";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FIELD_ROLES, type UserRole } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { orderPage, paymentsPage } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";
import { istDay, shortDay } from "./days";
import { EditText } from "./EditText";

/** One line of the sheet, listed or written. */
interface Row {
  key: string;
  day: string;
  order_id: number | null;
  order_no: string | null;
  client: string;
  area: string;
  work: string;
  status: string;
  next: string;
  done: boolean;
  ageing: number;
  remark: string;
  /** The Admin's remarks on a job they gave; the person's own is `remark`. */
  told?: string;
  listed?: WorkRow;
  entry?: Entry;
}
type Show = "all" | "today" | "older";
const DAY_SHEET_AGES = { warn: 3, severe: 7 };
const FILTERS = ["Date", "Order No", "Client", "Area", "Status", "Ageing"] as const;

const rowsOf = (s: { rows: WorkRow[]; entries: Entry[] }): Row[] => [
  ...s.rows.map((r): Row => ({
    key: `${r.kind}-${r.ref_id}`, day: istDay(r.date), order_id: r.order_id, order_no: r.order_no, client: r.client_name ?? "", area: r.area ?? "", work: r.work ?? "",
    status: r.marked ? "Completed" : r.status, next: r.next ?? "", done: !!r.done_at, ageing: r.ageing, remark: r.remark ?? "", listed: r,
  })),
  ...s.entries.map((e): Row => ({
    key: `manual-${e.id}`, day: e.day.slice(0, 10), order_id: e.order_id, order_no: e.order_no, client: e.client_name ?? "", area: e.area ?? "", work: e.note,
    status: e.completed_at ? "Completed" : "Pending", next: "", done: !!e.completed_at, ageing: e.ageing, remark: (e.batch ? e.my_remark : e.remarks) ?? "", told: (e.batch && e.remarks) || undefined, entry: e,
  })),
];

/** The sheet itself: a short line for each job, with the rest behind its arrow (owner, 2027-01-01). */
export function SheetList({ sheet, role, buttons, onEdit }: { sheet: Sheet; role: UserRole; buttons?: ReactNode; onEdit: (e: Entry | null) => void }) {
  const qc = useQueryClient();
  const [show, setShow] = useState<Show>("all");
  const [doneOpen, setDoneOpen] = useState(false);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [asking, setAsking] = useState<Entry | null>(null);
  const edit = sheet.can_edit;
  const refresh = () => qc.invalidateQueries({ queryKey: ["day-sheets"] });

  const all = useMemo(() => rowsOf(sheet).sort((a, b) => a.day.localeCompare(b.day)), [sheet]);
  const deleted = useMemo(() => rowsOf(sheet.deleted), [sheet]);
  const open = all.filter((r) => !r.done);
  const views: Record<Show, Row[]> = { all: open, today: open.filter((r) => r.day === sheet.day), older: open.filter((r) => r.day < sheet.day) };
  const t = useTableTools(
    [...views[show], ...all.filter((r) => r.done)],
    {
      Date: { date: (r) => r.day },
      "Order No": (r) => r.order_no ?? "None",
      Client: (r) => r.client || "None",
      Area: (r) => r.area || "None",
      Status: (r) => r.status,
      Ageing: { number: (r) => r.ageing, unit: "days" },
    },
    { more: (r) => `${r.work} ${r.next} ${r.told ?? ""} ${r.remark}`, placeholder: "Search order, client, area or work" },
  );
  const todo = t.rows.filter((r) => !r.done);
  const done = t.rows.filter((r) => r.done);

  // Each change says what it did, and how to take it back where that can be done.
  const act = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; said: string; undo?: () => Promise<unknown> }) => run(),
    onSuccess: (_, { said, undo }) => {
      toast.success(said, undo && { action: { label: "Undo", onClick: () => act.mutate({ run: undo, said: "Put back" }) } });
      return refresh();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save it")),
  });
  const complete = (r: Row, on: boolean) => {
    const run = (v: boolean) => () => (r.entry ? updateEntry(r.entry.id, { completed: v }) : markRow(r.listed!, { done: v }));
    act.mutate(on ? { run: run(true), said: "Completed on your day sheet", undo: run(false) } : { run: run(false), said: "Put back in your work" });
  };
  const putBack = (r: Row) => () => markRow(r.entry ? { kind: "given", ref_id: r.entry.id } : r.listed!, { hidden: false });
  const remove = (r: Row) => {
    const said = "Deleted from your day sheet";
    if (r.listed) return act.mutate({ run: () => markRow(r.listed!, { hidden: true }), said, undo: putBack(r) });
    const e = r.entry!;
    if (e.monthly_id) return setAsking(e);
    // A job the Admin gave can be put back; one's own is gone for good.
    if (e.batch) return act.mutate({ run: () => deleteEntry(e.id), said, undo: putBack(r) });
    if (askConfirm("Delete this job from your day sheet?")) act.mutate({ run: () => deleteEntry(e.id), said });
  };
  const saveRemark = async (r: Row, text: string) => {
    if (r.entry && !r.entry.batch) await updateEntry(r.entry.id, { remarks: text || null });
    else await saveRowRemark(r.entry ? { kind: "given", ref_id: r.entry.id } : r.listed!, text);
    await refresh();
  };
  const saveWork = async (r: Row, text: string) => {
    await saveOrderWork(r.order_id!, text);
    await refresh();
  };

  const line = (r: Row, actions: ReactNode) => <SheetLine key={r.key} r={r} role={role} own={edit} actions={actions} editable={edit} onRemark={(v) => saveRemark(r, v)} onWork={(v) => saveWork(r, v)} onEdit={onEdit} />;
  const busy = act.isPending;
  const SMALL = "h-8 gap-1 px-2 text-xs";
  const openActions = (r: Row) =>
    edit && (
      <>
        <Button size="sm" variant="outline" className={SMALL} disabled={busy} aria-label="Complete this on your day sheet" onClick={() => complete(r, true)}>
          <Check aria-hidden /> <span className="hidden sm:inline">Complete</span>
        </Button>
        <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" disabled={busy} aria-label="Delete this from your day sheet" title="Delete from your day sheet" onClick={() => remove(r)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </>
    );
  const doneActions = (r: Row) =>
    edit && (
      <>
        {/* Work that is really finished cannot be opened again from here. */}
        {(r.entry || r.listed?.marked) && (
          <Button size="sm" variant="ghost" className={SMALL} disabled={busy} onClick={() => complete(r, false)}>
            <RotateCcw aria-hidden /> Undo
          </Button>
        )}
        <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" disabled={busy} aria-label="Delete this from your day sheet" title="Delete from your day sheet" onClick={() => remove(r)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </>
    );

  return (
    <section className="surface-panel overflow-hidden" aria-label="Work on this day sheet">
      <div className="flex flex-wrap items-center gap-2 border-b p-2.5">
        <ViewTabs
          label="Work shown"
          views={[{ key: "all", label: "To do" }, { key: "today", label: "This date" }, { key: "older", label: "From before" }]}
          value={show}
          counts={{ all: views.all.length, today: views.today.length, older: views.older.length }}
          onChange={setShow}
        />
        <div className="min-w-0 flex-1 basis-56">{t.bar}</div>
        {edit && <Button size="sm" onClick={() => onEdit(null)}><Plus aria-hidden /> Add Job</Button>}
        {buttons}
      </div>
      {all.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/30 px-3 py-1 text-xs text-muted-foreground print:hidden" role="group" aria-label="Filters">
          {FILTERS.map((f) => <span key={f} className="inline-flex items-center">{f}{t.filter(f)}</span>)}
        </div>
      )}
      {todo.length === 0 ? (
        <p className="p-5 text-center text-sm text-muted-foreground">
          {t.narrowed && views[show].length > 0 ? "Nothing matches. Clear the search or a filter." : done.length ? "Nothing left to do here." : edit ? "No work is listed for this date. Add a job of your own if you did other work." : "No work is listed for this date."}
        </p>
      ) : (
        <ul className="divide-y">{todo.map((r) => line(r, openActions(r)))}</ul>
      )}
      {done.length > 0 && (
        <Fold open={doneOpen} onToggle={() => setDoneOpen((o) => !o)} label="Completed" count={done.length}>
          <ul className="divide-y">{done.map((r) => line(r, doneActions(r)))}</ul>
        </Fold>
      )}
      {deleted.length > 0 && (
        <Fold open={deletedOpen} onToggle={() => setDeletedOpen((o) => !o)} label={deletedOpen ? "Hide deleted" : "Show deleted"} count={deleted.length} quiet>
          <ul className="divide-y">
            {deleted.map((r) =>
              line(
                r,
                edit && (
                  <Button size="sm" variant="ghost" className={SMALL} disabled={busy} onClick={() => act.mutate({ run: putBack(r), said: "Put back on your day sheet" })}>
                    <RotateCcw aria-hidden /> Put Back
                  </Button>
                ),
              ),
            )}
          </ul>
        </Fold>
      )}
      {asking && (
        <DeleteRepeat
          entry={asking}
          onClose={() => setAsking(null)}
          onPick={(later) => {
            const e = asking;
            setAsking(null);
            act.mutate({
              run: () => deleteEntry(e.id, later),
              said: later ? "Deleted, and it will not come back" : "Deleted for this day",
              undo: e.batch && !later ? () => markRow({ kind: "given", ref_id: e.id }, { hidden: false }) : undefined,
            });
          }}
        />
      )}
    </section>
  );
}

/** A part of the sheet that stays folded until asked for. */
function Fold({ open, onToggle, label, count, quiet, children }: { open: boolean; onToggle: () => void; label: string; count: number; quiet?: boolean; children: ReactNode }) {
  return (
    <div className="border-t">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn("flex w-full items-center gap-1.5 px-3 py-2 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", quiet ? "text-xs text-muted-foreground" : "text-sm font-medium")}
      >
        <ChevronDown className={cn("h-4 w-4 transition-transform", !open && "-rotate-90")} aria-hidden />
        {label} <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{count}</span>
      </button>
      {open && <div className="border-t">{children}</div>}
    </div>
  );
}

/** Where a row's order number leads for whoever is reading, if they have a page for it. */
function hrefOf(r: Row, role: UserRole, own: boolean): string | null {
  if (r.listed?.kind === "payment") {
    const page = paymentsPage(role);
    return page && `${page}?open=${r.listed.ref_id}`;
  }
  if (r.listed?.kind === "recce" && FIELD_ROLES.includes(role) && own) return `/field/recce/${r.listed.ref_id}`;
  return r.order_id ? orderPage(role, String(r.order_id)) : null;
}

function SheetLine({ r, role, own, editable, actions, onRemark, onWork, onEdit }: { r: Row; role: UserRole; own: boolean; editable: boolean; actions: ReactNode; onRemark: (v: string) => Promise<void>; onWork: (v: string) => Promise<void>; onEdit: (e: Entry) => void }) {
  const short = useShortClient();
  const [open, setOpen] = useState(false);
  const e = r.entry;
  const label = r.order_no ?? (r.listed?.kind === "recce" ? "Open recce" : null);
  const href = hrefOf(r, role, own);
  const client = short(r.client);
  const wait = r.listed?.payment_days;
  const tags = (
    <>
      {e?.given_by_name && <span className="inline-flex items-center gap-1 text-primary"><UserRound className="h-3 w-3" aria-hidden /> From {e.given_by_name}</span>}
      {e?.monthly_id && <span className="inline-flex items-center gap-1 text-primary"><CalendarClock className="h-3 w-3" aria-hidden /> Repeats</span>}
      {e?.remind_at && !r.done && (
        <span className="inline-flex items-center gap-1 text-brand-orange">
          <BellRing className="h-3 w-3" aria-hidden /> {e.reminded_at ? "Reminded" : "Reminder"} {format(new Date(e.remind_at), "dd MMM, h:mm a")}
        </span>
      )}
    </>
  );
  const status = <span className={cn("whitespace-nowrap rounded-full px-1.5 py-px text-[11px] font-medium", r.done ? "bg-success/15 text-success" : "bg-brand-orange/15 text-brand-orange")}>{r.status}</span>;
  return (
    <li className="px-3 py-1.5 text-sm hover:bg-muted/20">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1 lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-center lg:gap-x-3">
          <div className="flex min-w-0 items-center gap-1.5">
            {label && (href ? <Link to={href} className="shrink-0 font-mono text-xs font-semibold text-primary hover:underline">{label}</Link> : <span className="shrink-0 font-mono text-xs font-semibold">{label}</span>)}
            {client ? <NameText className="truncate">{client}</NameText> : !label && <span className="text-xs text-muted-foreground">{e?.batch ? "Given job" : "Own job"}</span>}
          </div>
          <div className="min-w-0">
            <p className={cn("line-clamp-2 break-words lg:line-clamp-1", r.done && "text-muted-foreground")}>
              {r.next && !r.done ? (
                <>
                  <span className="font-medium">{r.next}</span>
                  {wait != null && <span className="text-brand-orange"> · {wait} days since the bill</span>}
                  {r.work && <span className="as-typed text-xs text-muted-foreground"> · {r.work}</span>}
                </>
              ) : (
                <span className="as-typed">{r.work || "–"}</span>
              )}
            </p>
            {(e?.given_by_name || e?.monthly_id || e?.remind_at || r.remark) && (
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                {tags}
                {r.told && <span className="as-typed min-w-0 max-w-full truncate">{r.told}</span>}
                {r.remark && <span className="as-typed min-w-0 max-w-full truncate">Remark: {r.remark}</span>}
              </p>
            )}
          </div>
        </div>
        <span className="hidden sm:inline">{status}</span>
        <AgingBadge days={r.ageing} thresholds={DAY_SHEET_AGES} />
        {actions && <div className="flex shrink-0 items-center" data-actions>{actions}</div>}
        <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-expanded={open} aria-label={open ? "Hide the details" : "Show the details and remark"} onClick={() => setOpen((o) => !o)}>
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </Button>
      </div>
      {open && (
        <dl className="mb-1.5 mt-1 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg bg-muted/40 p-2.5 text-sm [&_dt]:text-xs [&_dt]:leading-6 [&_dt]:text-muted-foreground">
          <dt>Status</dt>
          <dd>{status}</dd>
          <dt>{r.listed?.kind === "order" ? "Order date" : "Given on"}</dt>
          <dd>{shortDay(r.day)}</dd>
          {r.area && (<><dt>Area</dt><dd><NameText>{r.area}</NameText></dd></>)}
          <dt>Work</dt>
          <dd className="min-w-0">
            {/* The CSM writes the work details of their own orders on the sheet. */}
            <EditText value={r.work} label="Work details" editable={editable && r.listed?.kind === "order"} onSave={onWork} />
            {r.listed?.kind === "order" && <p className="text-[11px] text-muted-foreground">The client can read these.</p>}
          </dd>
          {r.told && (<><dt>Job remarks</dt><dd className="as-typed min-w-0 whitespace-pre-wrap break-words">{r.told}</dd></>)}
          <dt>Remark</dt>
          <dd className="min-w-0"><EditText value={r.remark} label="Remark" editable={editable} max={1000} onSave={onRemark} /></dd>
          {e && editable && !e.batch && (
            <>
              <dt><span className="sr-only">Change</span></dt>
              <dd><Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onEdit(e)}><Pencil aria-hidden /> Edit Job</Button></dd>
            </>
          )}
        </dl>
      )}
    </li>
  );
}

/** One day's copy of a repeating job: that day alone, or the whole rest of it. */
function DeleteRepeat({ entry, onClose, onPick }: { entry: Entry; onClose: () => void; onPick: (later: boolean) => void }) {
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete a repeating job</AlertDialogTitle>
          <AlertDialogDescription><span className="as-typed line-clamp-3">{entry.note}</span></AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2 sm:space-x-0">
          <AlertDialogCancel className="mt-0">Cancel</AlertDialogCancel>
          <Button variant="outline" onClick={() => onPick(false)}>Only This Day</Button>
          <Button variant="destructive" onClick={() => onPick(true)}>This and All Later Ones</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
