import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { BellRing, CalendarClock, Check, ChevronDown, Pencil, Plus, RotateCcw, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { deleteEntry, putBackEntries, saveOrderWork, saveRowRemark, updateEntry, type Entry, type Gone, type Sheet, type WorkRow } from "@/api/daySheets";
import { NameText } from "@/components/common/NameText";
import { useShortClient } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { WhatsAppShare } from "@/components/common/WhatsAppShare";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { rowOpen } from "@/hooks/useRowLink";
import { FIELD_ROLES, type UserRole } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import type { SheetPicture } from "@/lib/share-picture";
import { titleCase } from "@/lib/title-case";
import { orderPage, paymentsPage } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";
import { istDay, longDay, shortDay } from "./days";
import { EditText } from "./EditText";

/** One line of the sheet: work the system lists, or a custom job. */
interface Row {
  key: string;
  /** When it came to the person, for the views. */
  day: string;
  /** The order's own date. A custom job has none, and shows none. */
  orderDate: string | null;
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
  /** The giver's remarks on a job someone gave; the person's own is `remark`. */
  told?: string;
  listed?: WorkRow;
  entry?: Entry;
}
type Show = "all" | "today" | "older";
const FILTERS = ["Order Date", "Order No", "Client", "Area", "Status", "Ageing"] as const;

const listedRow = (r: WorkRow): Row => ({
  key: `${r.kind}-${r.ref_id}`, day: istDay(r.date), orderDate: r.order_date && istDay(r.order_date), order_id: r.order_id, order_no: r.order_no, client: r.client_name ?? "", area: r.area ?? "",
  work: r.work ?? "", status: r.status, next: r.next ?? "", done: !!r.done_at, ageing: r.ageing, remark: r.remark ?? "", listed: r,
});
const entryRow = (e: Entry): Row => ({
  key: `manual-${e.id}`, day: e.day.slice(0, 10), orderDate: null, order_id: e.order_id, order_no: e.order_no, client: e.client_name ?? "", area: e.area ?? "", work: e.note,
  status: e.completed_at ? "Completed" : "Pending", next: "", done: !!e.completed_at, ageing: e.ageing, remark: (e.batch ? e.my_remark : e.remarks) ?? "", told: (e.batch && e.remarks) || undefined, entry: e,
});
const noOf = (r: Row) => r.order_no ?? (r.listed?.kind === "recce" ? "Open Recce" : null);
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** The nine columns as the picture for WhatsApp has them (owner, 2027-01-02). */
const COLUMNS: SheetPicture["columns"] = [
  { label: "S.No", width: 52, align: "center" },
  { label: "Order Date", width: 98 },
  { label: "Order No", width: 104, align: "center" },
  { label: "Client", width: 150 },
  { label: "Area", width: 120 },
  { label: "Work Details", width: 270 },
  { label: "Status", width: 140 },
  { label: "Ageing", width: 72, align: "center" },
  { label: "Remarks", width: 190 },
];

/**
 * The day sheet as a table, and as cards on a phone (owner, 2027-01-02). Work to do comes first, the
 * oldest on top; what was finished that day is folded below it. Listed work leaves by itself, so only
 * custom jobs have a tick and a bin.
 */
export function SheetTable({ sheet, role, onEdit }: { sheet: Sheet; role: UserRole; onEdit: (e: Entry | null) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const short = useShortClient();
  const [show, setShow] = useState<Show>("all");
  const [doneOpen, setDoneOpen] = useState(false);
  const [asking, setAsking] = useState<Entry | null>(null);
  const edit = sheet.can_edit;
  const refresh = () => qc.invalidateQueries({ queryKey: ["day-sheets"] });

  const all = useMemo(() => [...sheet.rows.map(listedRow), ...sheet.entries.map(entryRow)].sort((a, b) => a.day.localeCompare(b.day)), [sheet]);
  const open = all.filter((r) => !r.done);
  const views: Record<Show, Row[]> = { all: open, today: open.filter((r) => r.day === sheet.day), older: open.filter((r) => r.day < sheet.day) };
  const t = useTableTools(
    [...views[show], ...all.filter((r) => r.done)],
    {
      "Order Date": { date: (r) => r.orderDate },
      "Order No": (r) => r.order_no ?? "None",
      Client: (r) => r.client || "None",
      Area: (r) => r.area || "None",
      Status: (r) => r.status,
      Ageing: { number: (r) => r.ageing, unit: "days" },
    },
    { more: (r) => `${r.work} ${r.next} ${r.told ?? ""} ${r.remark} ${r.entry?.given_by_name ?? ""}`, placeholder: "Search order, client, area or work" },
  );
  const todo = t.rows.filter((r) => !r.done);
  const done = t.rows.filter((r) => r.done);
  const oldest = Math.max(0, ...todo.map((r) => r.ageing));
  const totals = [`Total ${todo.length + done.length}`, `To Do ${todo.length}`, `Completed ${done.length}`, ...(todo.length ? [`Oldest ${titleCase(days(oldest))}`] : [])];

  // Each change says what it did, and how to take it back.
  const act = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; said: string; undo?: (ran: unknown) => Promise<unknown> }) => run(),
    onSuccess: (ran, { said, undo }) => {
      toast.success(said, undo && { action: { label: "Undo", onClick: () => act.mutate({ run: () => undo(ran), said: "Put back" }) } });
      return refresh();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save it")),
  });
  const complete = (e: Entry, on: boolean) => {
    const run = (completed: boolean) => () => updateEntry(e.id, { completed });
    act.mutate(on ? { run: run(true), said: "Job completed", undo: run(false) } : { run: run(false), said: "Put back in your work" });
  };
  const drop = (e: Entry, later: boolean) =>
    act.mutate({
      run: async () => (await deleteEntry(e.id, later)).gone,
      said: later ? "Deleted, and it will not come back" : e.monthly_id ? "Deleted for this day" : "Job deleted",
      undo: (gone) => putBackEntries(gone as Gone),
    });
  const saveRemark = async (r: Row, text: string) => {
    if (r.entry && !r.entry.batch) await updateEntry(r.entry.id, { remarks: text || null });
    else await saveRowRemark(r.entry ? { kind: "given", ref_id: r.entry.id } : r.listed!, text);
    await refresh();
  };
  const saveWork = async (r: Row, text: string) => {
    await saveOrderWork(r.order_id!, text);
    await refresh();
  };

  // ---- What each column shows, in the table and on the cards ----
  const orderNo = (r: Row) => {
    const label = noOf(r);
    if (!label) return <span className="text-muted-foreground">–</span>;
    const href = hrefOf(r, role, edit);
    return href ? <Link to={href} className="font-mono text-xs font-bold text-primary hover:underline">{label}</Link> : <span className="font-mono text-xs font-bold">{label}</span>;
  };
  const work = (r: Row) => (
    <>
      {/* The CSM writes the work details of their own orders on the sheet. */}
      <EditText value={r.work} label="Work details" editable={edit && r.listed?.kind === "order"} onSave={(v) => saveWork(r, v)} />
      {r.entry && <JobTags e={r.entry} done={r.done} />}
    </>
  );
  const remark = (r: Row) => (
    <>
      {r.told && <p className="as-typed whitespace-pre-wrap break-words text-xs text-muted-foreground">{r.told}</p>}
      <EditText value={r.remark} label="Remarks" editable={edit} max={1000} onSave={(v) => saveRemark(r, v)} />
    </>
  );
  const status = (r: Row) => (
    <>
      <span className={cn("inline-block rounded-full px-2 py-0.5 text-xs font-medium", r.done ? "bg-success/15 text-success" : "bg-brand-orange/15 text-brand-orange")}>{r.status}</span>
      {!r.done && r.next && <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{r.next}</span>}
      {r.listed?.payment_days != null && <span className="block text-[11px] text-brand-orange">{days(r.listed.payment_days)} since the bill</span>}
    </>
  );
  const ICON = "h-9 w-9 lg:h-8 lg:w-8";
  const actions = (r: Row) => {
    const e = r.entry;
    if (!e || !edit) return null;
    return (
      <div className="flex items-center justify-end gap-0.5" data-actions>
        {r.done ? (
          <Button size="icon" variant="ghost" className={ICON} disabled={act.isPending} aria-label="Put this job back in your work" title="Not completed yet" onClick={() => complete(e, false)}>
            <RotateCcw aria-hidden />
          </Button>
        ) : (
          <Button size="icon" variant="outline" className={cn(ICON, "border-success/50 text-success hover:bg-success/10 hover:text-success")} disabled={act.isPending} aria-label="Mark this job completed" title="Mark completed" onClick={() => complete(e, true)}>
            <Check aria-hidden />
          </Button>
        )}
        {!e.batch && !r.done && (
          <Button size="icon" variant="ghost" className={cn(ICON, "text-primary")} aria-label="Edit this job" title="Edit" onClick={() => onEdit(e)}>
            <Pencil aria-hidden />
          </Button>
        )}
        <Button size="icon" variant="ghost" className={cn(ICON, "text-destructive hover:bg-destructive/10 hover:text-destructive")} disabled={act.isPending} aria-label="Delete this job" title="Delete" onClick={() => (e.monthly_id ? setAsking(e) : drop(e, false))}>
          <Trash2 aria-hidden />
        </Button>
      </div>
    );
  };
  /** A press on the row: the order, or one's own job to edit. */
  const opens = (r: Row) => {
    const href = hrefOf(r, role, edit);
    return rowOpen(href ? () => navigate({ href }) : edit && r.entry && !r.entry.batch && !r.done && (() => onEdit(r.entry!)));
  };

  const picture = (): SheetPicture => {
    const cells = (r: Row, i: number) => [
      i + 1, r.orderDate && shortDay(r.orderDate), r.order_no, short(r.client), r.area,
      [r.work, r.entry?.given_by_name && `Given By ${r.entry.given_by_name}`].filter(Boolean).join("\n"),
      titleCase(r.status), titleCase(days(r.ageing)), [r.told, r.remark].filter(Boolean).join("\n"),
    ];
    return {
      title: "Day Sheet",
      lines: [`${sheet.person.name}, ${roleLabel(sheet.person.role)}`, longDay(sheet.day)],
      columns: COLUMNS,
      rows: [...todo.map(cells), ...(done.length ? [[`Completed (${done.length})`], ...done.map((r, i) => cells(r, todo.length + i))] : [])],
      footer: totals.join("   ·   "),
    };
  };

  const cols = edit ? 10 : 9;
  const nothing =
    t.narrowed && views[show].length > 0 ? "Nothing matches. Clear the search or a filter." : done.length ? "Nothing left to do here." : edit ? "No work is listed for this date. Add a job of your own if you did other work." : "No work is listed for this date.";
  const TH = "px-2.5 py-2.5 text-left text-xs font-semibold text-primary";
  const TD = "px-2.5 py-2 align-top text-sm";
  const tr = (r: Row, i: number) => {
    const { className, ...row } = opens(r);
    return (
      <tr key={r.key} {...row} className={cn("border-b last:border-0 hover:bg-primary/5", r.done && "text-muted-foreground", className)}>
        <td className={cn(TD, "text-center font-bold tabular-nums")}>{i + 1}</td>
        <td className={cn(TD, "whitespace-nowrap")}>{r.orderDate ? shortDay(r.orderDate) : "–"}</td>
        <td className={cn(TD, "whitespace-nowrap text-center")}>{orderNo(r)}</td>
        <td className={cn(TD, "min-w-28")}>{r.client ? <NameText>{short(r.client)}</NameText> : "–"}</td>
        <td className={cn(TD, "min-w-24")}>{r.area ? <NameText>{r.area}</NameText> : "–"}</td>
        {/* A press beside text being written must not open the order. */}
        <td className={cn(TD, "min-w-52 max-w-md")} data-no-row-link={edit || undefined}>{work(r)}</td>
        <td className={TD}><div className="min-w-36">{status(r)}</div></td>
        <td className={cn(TD, "text-center")}><Ageing r={r} /></td>
        <td className={cn(TD, "max-w-xs")} data-no-row-link={edit || undefined}><div className="min-w-36">{remark(r)}</div></td>
        {edit && <td className={cn(TD, "whitespace-nowrap")}>{actions(r)}</td>}
      </tr>
    );
  };
  const card = (r: Row, i: number) => (
    <li key={r.key} className={cn("grid gap-1.5 p-3 text-sm", r.done && "text-muted-foreground")}>
      <div className="flex items-center gap-2">
        <span className="min-w-5 text-center text-xs font-bold tabular-nums">{i + 1}</span>
        {orderNo(r)}
        <span className="ml-auto flex items-center gap-1.5"><Ageing r={r} /></span>
        {actions(r)}
      </div>
      {(r.client || r.area || r.orderDate) && (
        <p className="min-w-0 break-words text-xs text-muted-foreground">
          {r.client && <NameText className="font-medium text-foreground">{short(r.client)}</NameText>}
          {r.client && (r.area || r.orderDate) && " · "}
          {[r.area, r.orderDate && `Order Date ${shortDay(r.orderDate)}`].filter(Boolean).join(" · ")}
        </p>
      )}
      <div className="min-w-0">{work(r)}</div>
      <div>{status(r)}</div>
      <div className="flex min-w-0 gap-1.5"><span className="shrink-0 pt-0.5 text-xs text-muted-foreground">Remarks</span><div className="min-w-0 flex-1">{remark(r)}</div></div>
    </li>
  );

  return (
    <>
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
          {edit && <Button onClick={() => onEdit(null)}><Plus aria-hidden /> Add Job</Button>}
          {sheet.can_share && (
            <WhatsAppShare
              picture={picture}
              fileName={`Day Sheet ${sheet.person.name} ${sheet.day}.png`}
              text={`Day Sheet, ${sheet.person.name}, ${longDay(sheet.day)}`}
              groupLink={sheet.group?.link}
              groupName={sheet.group?.name}
              disabled={todo.length + done.length === 0}
            />
          )}
        </div>
        {all.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/30 px-3 py-1 text-xs text-muted-foreground lg:hidden print:hidden" role="group" aria-label="Filters">
            {FILTERS.map((f) => <span key={f} className="inline-flex items-center">{f}{t.filter(f)}</span>)}
          </div>
        )}

        <div className="lg:hidden">
          {todo.length === 0 ? <p className="p-5 text-center text-sm text-muted-foreground">{nothing}</p> : <ol className="divide-y">{todo.map(card)}</ol>}
          {done.length > 0 && (
            <Fold open={doneOpen} onToggle={() => setDoneOpen((o) => !o)} label="Completed" count={done.length}>
              <ol className="divide-y">{done.map((r, i) => card(r, todo.length + i))}</ol>
            </Fold>
          )}
        </div>
        <div className="hidden overflow-x-auto lg:block">
          <table className="w-full">
            <thead>
              <tr className="border-b bg-primary/10">
                <th className={cn(TH, "text-center font-bold")}>S.No</th>
                <th className={cn(TH, "whitespace-nowrap")}>Order Date{t.filter("Order Date")}</th>
                <th className={cn(TH, "whitespace-nowrap text-center font-bold")}>Order No{t.filter("Order No")}</th>
                <th className={TH}>Client{t.filter("Client")}</th>
                <th className={TH}>Area{t.filter("Area")}</th>
                <th className={TH}>
                  Work Details
                  {edit && sheet.rows.some((r) => r.kind === "order") && <span className="block text-[11px] font-normal text-muted-foreground">On an order, the client can read these</span>}
                </th>
                <th className={TH}>Status{t.filter("Status")}</th>
                <th className={cn(TH, "whitespace-nowrap text-center")}>Ageing{t.filter("Ageing")}</th>
                <th className={TH}>Remarks</th>
                {edit && <th className={TH}><span className="sr-only">Complete Or Delete</span></th>}
              </tr>
            </thead>
            <tbody>
              {todo.length === 0 && <tr><td colSpan={cols} className="p-6 text-center text-sm text-muted-foreground">{nothing}</td></tr>}
              {todo.map(tr)}
            </tbody>
            {done.length > 0 && (
              <tbody className="border-t">
                <tr>
                  <td colSpan={cols} className="p-0"><FoldButton open={doneOpen} onToggle={() => setDoneOpen((o) => !o)} label="Completed" count={done.length} /></td>
                </tr>
                {doneOpen && done.map((r, i) => tr(r, todo.length + i))}
              </tbody>
            )}
          </table>
        </div>

        {all.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-brand-orange/10 px-3 py-2 text-xs font-semibold tabular-nums">
            {totals.map((x) => <span key={x}>{x}</span>)}
            {sheet.can_share && (
              <span className="font-normal text-muted-foreground sm:ml-auto">{sheet.group?.name ? <>WhatsApp Group: <span className="as-typed">{sheet.group.name}</span></> : "No WhatsApp group is set. Pick it in WhatsApp when sharing."}</span>
            )}
          </div>
        )}
      </section>

      {sheet.coming.length > 0 && (
        <SideJobs title="Coming Up" jobs={sheet.coming} startOpen>
          {(e) =>
            edit && (
              <>
                {!e.batch && <Button size="icon" variant="ghost" className={cn(ICON, "text-primary")} aria-label="Edit this job" title="Edit" onClick={() => onEdit(e)}><Pencil aria-hidden /></Button>}
                <Button size="icon" variant="ghost" className={cn(ICON, "text-destructive")} disabled={act.isPending} aria-label="Delete this job" title="Delete" onClick={() => drop(e, false)}><Trash2 aria-hidden /></Button>
              </>
            )
          }
        </SideJobs>
      )}
      {sheet.deleted.length > 0 && (
        <SideJobs title="Deleted Jobs" jobs={sheet.deleted}>
          {(e) =>
            edit && (
              <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ run: () => putBackEntries({ entries: [e.id], repeating: null }), said: "Put back on your day sheet" })}>
                <RotateCcw aria-hidden /> Put Back
              </Button>
            )
          }
        </SideJobs>
      )}
      {asking && (
        <DeleteRepeat
          entry={asking}
          onClose={() => setAsking(null)}
          onPick={(later) => {
            setAsking(null);
            drop(asking, later);
          }}
        />
      )}
    </>
  );
}

/** In calendar days, green to red. Finished work has stopped ageing and is left plain. */
function Ageing({ r }: { r: Row }) {
  const tone = r.done ? "text-muted-foreground" : r.ageing >= 7 ? "bg-destructive/10 text-destructive" : r.ageing >= 3 ? "bg-brand-orange/15 text-brand-orange" : "bg-success/15 text-success";
  return <span className={cn("inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums", tone)}>{days(r.ageing)}</span>;
}

/** Who gave a custom job, that it repeats, and its reminder. */
function JobTags({ e, done }: { e: Entry; done?: boolean }) {
  if (!e.given_by_name && !e.monthly_id && (!e.remind_at || done)) return null;
  return (
    <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 text-[11px]">
      {e.given_by_name && <span className="inline-flex items-center gap-1 font-medium text-primary"><UserRound className="h-3 w-3" aria-hidden /> Given By {e.given_by_name}</span>}
      {e.monthly_id && <span className="inline-flex items-center gap-1 text-primary"><CalendarClock className="h-3 w-3" aria-hidden /> Repeats</span>}
      {e.remind_at && !done && (
        <span className="inline-flex items-center gap-1 text-brand-orange">
          <BellRing className="h-3 w-3" aria-hidden /> {e.reminded_at ? "Reminded" : "Reminder"} {format(new Date(e.remind_at), "dd MMM, h:mm a")}
        </span>
      )}
    </p>
  );
}

function FoldButton({ open, onToggle, label, count }: { open: boolean; onToggle: () => void; label: string; count: number }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-sm font-medium hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronDown className={cn("h-4 w-4 transition-transform", !open && "-rotate-90")} aria-hidden />
      {label} <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}

/** A part of the sheet that stays folded until asked for. */
function Fold({ children, ...head }: { open: boolean; onToggle: () => void; label: string; count: number; children: ReactNode }) {
  return (
    <div className="border-t">
      <FoldButton {...head} />
      {head.open && <div className="border-t">{children}</div>}
    </div>
  );
}

/** Custom jobs that are not on the table: those of a later date, and those deleted. */
function SideJobs({ title, jobs, startOpen = false, children }: { title: string; jobs: Entry[]; startOpen?: boolean; children: (e: Entry) => ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <section className="surface-panel mt-4 overflow-hidden" aria-label={title}>
      <FoldButton open={open} onToggle={() => setOpen((o) => !o)} label={title} count={jobs.length} />
      {open && (
        <ul className="divide-y border-t">
          {jobs.map((e) => (
            <li key={e.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="w-24 shrink-0 text-xs font-semibold tabular-nums">{shortDay(e.day.slice(0, 10))}</span>
              <div className="min-w-0 flex-1">
                <p className="as-typed line-clamp-2 break-words">{e.note}</p>
                <JobTags e={e} />
              </div>
              <div className="flex shrink-0 items-center" data-actions>{children(e)}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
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
