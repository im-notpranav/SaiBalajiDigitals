import { NameText } from "@/components/common/NameText";
import { askConfirm } from "@/lib/title-case";
import { useShortClient } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { isTouch } from "@/hooks/useKeyboardNav";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { BellRing, CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, Loader2, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { AgingBadge } from "@/components/dashboard/DashboardBits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/api/client";
import { FIELD_ROLES, isViewOnly, useAuth, type UserRole } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { orderPage, paymentsPage } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const Route = createFileRoute("/_portal/day-sheet")({
  head: () => ({ meta: [{ title: "Day Sheet — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { day?: string; user?: number } => ({
    day: typeof s.day === "string" && DAY_RE.test(s.day) ? s.day : undefined,
    user: Number.isInteger(Number(s.user)) && Number(s.user) > 0 ? Number(s.user) : undefined,
  }),
  component: DaySheetPage,
});

const VIEW_ALL = new Set(["ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD"]);

/** Work the system lists by itself. */
interface WorkRow {
  kind: "order" | "production" | "design" | "line" | "job" | "recce" | "bill" | "payment";
  ref_id: number;
  date: string;
  order_id: number | null;
  order_no: string | null;
  client_name: string | null;
  area: string | null;
  work: string | null;
  status: string;
  done_at: string | null;
  ageing: number;
  remark: string | null;
}
/** A job the person wrote themself. Only these are completed here. */
interface Entry {
  id: number;
  day: string;
  client_name: string | null;
  area: string | null;
  note: string;
  remarks: string | null;
  time: string | null;
  order_id: number | null;
  order_no: string | null;
  remind_at: string | null;
  reminded_at: string | null;
  completed_at: string | null;
  ageing: number;
  monthly_id: number | null;
}
/** Work that comes back on the sheet every month. */
interface Monthly {
  id: number;
  starts_on: string;
  time: string;
  note: string;
  client_name: string | null;
  area: string | null;
  remarks: string | null;
  order_no: string | null;
  next_day: string;
}
interface Sheet {
  day: string;
  person: { id: number; name: string; role: string };
  rows: WorkRow[];
  entries: Entry[];
  monthly: Monthly[];
  can_edit: boolean;
}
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
  done: boolean;
  ageing: number;
  remark: string;
  listed?: WorkRow;
  entry?: Entry;
}

const IST_MS = 330 * 60_000;
const istDay = (iso: string) => new Date(new Date(iso).getTime() + IST_MS).toISOString().slice(0, 10);
const todayIst = () => istDay(new Date().toISOString());
const shift = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const DAY_SHEET_AGES = { warn: 3, severe: 7 };

/**
 * One person's day, for every employee (owner, 2026-12-25): the work given to them that day, what
 * is still unfinished from before, and the manual jobs they add. They write a remark beside each.
 */
function DaySheetPage() {
  const { user } = useAuth();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const day = search.day ?? todayIst();
  const viewAll = VIEW_ALL.has(user?.role ?? "");
  const who = viewAll ? search.user : undefined;
  const set = (next: { day?: string; user?: number }) => navigate({ search: { ...search, ...next }, replace: true });

  const people = useQuery({
    queryKey: ["day-sheets", "people", day],
    queryFn: () => apiFetch<{ people: { id: number; name: string; role: string; entries: number }[] }>(`/day-sheets/people?day=${day}`),
    enabled: viewAll,
  });
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["day-sheets", who ?? "me", day],
    queryFn: () => apiFetch<Sheet>(`/day-sheets?day=${day}${who ? `&user=${who}` : ""}`),
  });

  return (
    <>
      <PageHeader
        title={viewAll ? "Day Sheets" : "My Day Sheet"}
        description={
          viewAll
            ? "Pick an employee to see their work for a day, and what is still unfinished from before."
            : "Your work for the day, and what is still unfinished from before. Add your own jobs too."
        }
        crumbs={[{ label: "Day Sheet" }]}
      />
      <div className="surface-panel mb-4 flex flex-col gap-3 p-3 sm:flex-row sm:items-end">
        <div className="flex items-end gap-1">
          <Button variant="outline" size="icon" aria-label="Day before" onClick={() => set({ day: shift(day, -1) })}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <label className="grid gap-1">
            <span className="text-xs font-semibold text-muted-foreground">Date</span>
            <Input type="date" value={day} max={todayIst()} onChange={(e) => DAY_RE.test(e.target.value) && set({ day: e.target.value })} className="w-40" />
          </label>
          <Button variant="outline" size="icon" aria-label="Next day" disabled={day >= todayIst()} onClick={() => set({ day: shift(day, 1) })}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          {day !== todayIst() && (
            <Button variant="ghost" onClick={() => set({ day: undefined })}>
              Today
            </Button>
          )}
        </div>
        {viewAll && (
          <label className="grid gap-1 sm:w-80">
            <span className="text-xs font-semibold text-muted-foreground">Employee</span>
            <Select value={who ? String(who) : "me"} onValueChange={(v) => set({ user: v === "me" ? undefined : Number(v) })}>
              <SelectTrigger aria-label="Employee"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="me">Me</SelectItem>
                {(people.data?.people ?? []).filter((p) => p.id !== user?.id).map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name} · {roleLabel(p.role)}
                    {p.entries ? ` (${p.entries} manual)` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        )}
        <p className="text-sm text-muted-foreground sm:ml-auto">{longDay(day)}</p>
      </div>

      {isLoading ? (
        <LoadingState />
      ) : error || !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <SheetTable key={`${data.person.id}-${data.day}`} sheet={isViewOnly(user?.role) ? { ...data, can_edit: false } : data} role={(user?.role ?? "CSM") as UserRole} />
      )}
    </>
  );
}

type Show = "all" | "today" | "older" | "done";

function SheetTable({ sheet, role }: { sheet: Sheet; role: UserRole }) {
  const short = useShortClient();
  const qc = useQueryClient();
  const [show, setShow] = useState<Show>("all");
  const [form, setForm] = useState<{ entry?: Entry; monthly?: Monthly; repeat?: boolean } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["day-sheets"] });
  const failed = (err: unknown) => toast.error(friendlyError(err, "Could not save it"));

  const all = useMemo<Row[]>(() => {
    const listed = sheet.rows.map((r): Row => ({
      key: `${r.kind}-${r.ref_id}`, day: istDay(r.date), order_id: r.order_id, order_no: r.order_no, client: r.client_name ?? "", area: r.area ?? "",
      work: r.work ?? "", status: r.status, done: !!r.done_at, ageing: r.ageing, remark: r.remark ?? "", listed: r,
    }));
    const written = sheet.entries.map((e): Row => ({
      key: `manual-${e.id}`, day: e.day.slice(0, 10), order_id: e.order_id, order_no: e.order_no, client: e.client_name ?? "", area: e.area ?? "",
      work: e.note, status: e.completed_at ? "Completed" : "Pending", done: !!e.completed_at, ageing: e.ageing, remark: e.remarks ?? "", entry: e,
    }));
    return [...listed, ...written].sort((a, b) => Number(a.done) - Number(b.done) || a.day.localeCompare(b.day));
  }, [sheet]);
  const views: Record<Show, Row[]> = {
    all,
    today: all.filter((r) => r.day === sheet.day),
    older: all.filter((r) => r.day < sheet.day && !r.done),
    done: all.filter((r) => r.done),
  };
  const t = useTableTools(
    views[show],
    {
      Date: { date: (r) => r.day },
      "Order No": (r) => r.order_no ?? "None",
      Client: (r) => r.client || "None",
      Area: (r) => r.area || "None",
      Status: (r) => r.status,
      Ageing: { number: (r) => r.ageing, unit: "days" },
    },
    { more: (r) => `${r.work} ${r.remark}`, placeholder: "Search order, client, area or work" },
  );

  const patch = useMutation({
    mutationFn: ({ id, ...data }: { id: number; completed?: boolean; remarks?: string }) => apiFetch(`/day-sheets/${id}`, { method: "PATCH", data }),
    onSuccess: refresh,
    onError: failed,
  });
  const remove = useMutation({ mutationFn: (id: number) => apiFetch(`/day-sheets/${id}`, { method: "DELETE" }), onSuccess: refresh, onError: failed });
  const saveRemark = async (r: Row, text: string) => {
    if (r.entry) await apiFetch(`/day-sheets/${r.entry.id}`, { method: "PATCH", data: { remarks: text || null } });
    else await apiFetch("/day-sheets/remark", { method: "PUT", data: { kind: r.listed!.kind, ref_id: r.listed!.ref_id, remark: text } });
    await refresh();
  };
  const saveWork = async (r: Row, text: string) => {
    await apiFetch(`/day-sheets/orders/${r.order_id}/work`, { method: "PUT", data: { work_details: text } });
    await refresh();
  };

  /** Where a row's order number leads for whoever is reading, if they have a page for it. */
  const hrefOf = (r: Row): string | null => {
    if (r.listed?.kind === "payment") {
      const page = paymentsPage(role);
      return page && `${page}?open=${r.listed.ref_id}`;
    }
    if (r.listed?.kind === "recce" && FIELD_ROLES.includes(role) && sheet.can_edit) return `/field/recce/${r.listed.ref_id}`;
    return r.order_id ? orderPage(role, String(r.order_id)) : null;
  };
  const orderNo = (r: Row) => {
    const label = r.order_no ?? (r.listed?.kind === "recce" ? "Open recce" : null);
    if (!label) return <span className="text-muted-foreground">–</span>;
    const href = hrefOf(r);
    return href ? <Link to={href} className="font-mono text-xs font-semibold text-primary hover:underline">{label}</Link> : <span className="font-mono text-xs font-semibold">{label}</span>;
  };
  // The CSM writes the work details of their own orders on the sheet.
  const work = (r: Row) => (
    <EditText value={r.work} label="Work details" editable={sheet.can_edit && r.listed?.kind === "order"} onSave={(v) => saveWork(r, v)}>
      {r.entry?.monthly_id && (
        <span className="mt-0.5 flex items-center gap-1 text-xs text-primary">
          <CalendarClock className="h-3 w-3" aria-hidden /> Monthly work
        </span>
      )}
      {r.entry?.remind_at && !r.done && (
        <span className="mt-0.5 flex items-center gap-1 text-xs text-brand-orange">
          <BellRing className="h-3 w-3" aria-hidden /> {r.entry.reminded_at ? "Reminded" : "Reminder"} {format(new Date(r.entry.remind_at), "dd MMM, h:mm a")}
        </span>
      )}
    </EditText>
  );
  const remark = (r: Row) => <EditText value={r.remark} label="Remarks" editable={sheet.can_edit} max={1000} onSave={(v) => saveRemark(r, v)} />;
  const status = (r: Row) => (
    <span className={cn("inline-block rounded-full px-2 py-0.5 text-xs font-medium", r.done ? "bg-success/15 text-success" : "bg-brand-orange/15 text-brand-orange")}>{r.status}</span>
  );
  const actions = (r: Row) => {
    if (!r.entry || !sheet.can_edit) return null;
    const e = r.entry;
    return (
      <div className="flex items-center justify-end gap-1">
        {r.done ? (
          <Button size="sm" variant="ghost" disabled={patch.isPending} onClick={() => patch.mutate({ id: e.id, completed: false })}>
            <RotateCcw aria-hidden /> Reopen
          </Button>
        ) : (
          <Button size="sm" disabled={patch.isPending} onClick={() => patch.mutate({ id: e.id, completed: true })}>
            <CheckCircle2 aria-hidden /> Complete
          </Button>
        )}
        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Edit this job" onClick={() => setForm({ entry: e })}><Pencil className="h-3.5 w-3.5" /></Button>
        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove this job" disabled={remove.isPending} onClick={() => { if (askConfirm("Remove this job from your day sheet?")) remove.mutate(e.id); }}>
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    );
  };
  const TH = "whitespace-nowrap px-3 py-2.5 text-left text-xs font-medium text-muted-foreground";
  const TD = "px-3 py-2.5 align-top text-sm";

  return (
    <>
    <section className="surface-panel overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <ViewTabs
          label="Work shown"
          views={[{ key: "all", label: "All" }, { key: "today", label: "This date" }, { key: "older", label: "Pending from before" }, { key: "done", label: "Finished" }]}
          value={show}
          counts={{ all: views.all.length, today: views.today.length, older: views.older.length, done: views.done.length }}
          onChange={setShow}
        />
        <div className="min-w-64 flex-1">{t.bar}</div>
        {sheet.can_edit && <Button onClick={() => setForm({})}><Plus aria-hidden /> Add Job</Button>}
      </div>
      {views[show].length === 0 ? (
        <div className="p-6"><EmptyState title="Nothing here" description={sheet.can_edit ? "No work is listed for this date. Add a job of your own if you did other work." : "No work is listed for this date."} /></div>
      ) : (
        <>
          <ol className="divide-y md:hidden">
            {t.rows.map((r, i) => (
              <li key={r.key} className="grid gap-1.5 p-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
                  {orderNo(r)}
                  <span className="ml-auto flex items-center gap-1.5">{status(r)}<AgingBadge days={r.ageing} thresholds={DAY_SHEET_AGES} /></span>
                </div>
                <div className="text-xs text-muted-foreground">{[shortDay(r.day), short(r.client), r.area].filter(Boolean).join(" · ")}</div>
                {work(r)}
                <div className="flex gap-1 text-xs"><span className="shrink-0 pt-0.5 text-muted-foreground">Remarks:</span>{remark(r)}</div>
                {actions(r)}
              </li>
            ))}
          </ol>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-muted/30">
                  <th className={TH}>S.No</th>
                  <th className={TH}>{sheet.person.role === "CSM" ? "Order date" : "Assigned on"}{t.filter("Date")}</th>
                  <th className={TH}>Order No{t.filter("Order No")}</th>
                  <th className={TH}>Client{t.filter("Client")}</th>
                  <th className={TH}>Area{t.filter("Area")}</th>
                  <th className={TH}>
                    Work details
                    {sheet.person.role === "CSM" && <span className="block text-[11px] font-normal normal-case text-muted-foreground">The client can read these</span>}
                  </th>
                  <th className={TH}>Status{t.filter("Status")}</th>
                  <th className={TH}>Ageing{t.filter("Ageing")}</th>
                  <th className={TH}>Remarks</th>
                  {sheet.can_edit && <th className={TH}><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && <NoMatch cols={sheet.can_edit ? 10 : 9} />}
                {t.rows.map((r, i) => (
                  <tr key={r.key} className="border-b last:border-0 hover:bg-muted/20">
                    <td className={cn(TD, "tabular-nums text-muted-foreground")}>{i + 1}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{shortDay(r.day)}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{orderNo(r)}</td>
                    <td className={TD}>{short(r.client) ? <NameText>{short(r.client)}</NameText> : "–"}</td>
                    <td className={TD}>{r.area || "–"}</td>
                    <td className={cn(TD, "min-w-56 max-w-md")}>{work(r)}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{status(r)}</td>
                    <td className={TD}><AgingBadge days={r.ageing} thresholds={DAY_SHEET_AGES} /></td>
                    <td className={cn(TD, "min-w-44 max-w-xs")}>{remark(r)}</td>
                    {sheet.can_edit && <td className={cn(TD, "whitespace-nowrap")}>{actions(r)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
    {(sheet.can_edit || sheet.monthly.length > 0) && (
      <MonthlyList jobs={sheet.monthly} canEdit={sheet.can_edit} onAdd={() => setForm({ repeat: true })} onEdit={(monthly) => setForm({ monthly })} onChanged={refresh} />
    )}
    {form && <JobDialog entry={form.entry ?? null} monthly={form.monthly ?? null} repeat={form.repeat} day={sheet.day} onClose={() => setForm(null)} onSaved={() => { setForm(null); void refresh(); }} />}
    </>
  );
}

const clock = (time: string) => format(new Date(`2000-01-01T${time}:00`), "h:mm a");
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** The person's monthly work (owner, 2026-12-26): each comes back on its day, with a reminder. */
function MonthlyList({ jobs, canEdit, onAdd, onEdit, onChanged }: { jobs: Monthly[]; canEdit: boolean; onAdd: () => void; onEdit: (m: Monthly) => void; onChanged: () => void }) {
  const stop = useMutation({
    mutationFn: (id: number) => apiFetch(`/day-sheets/monthly/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Monthly work stopped");
      onChanged();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not stop it")),
  });
  return (
    <section className="surface-panel mt-4 overflow-hidden" aria-labelledby="monthly-work">
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <div className="min-w-0 flex-1">
          <h2 id="monthly-work" className="font-semibold">Monthly Work</h2>
          <p className="text-xs text-muted-foreground">Comes back on the day sheet, with a reminder, on the same day every month.</p>
        </div>
        {canEdit && <Button variant="outline" onClick={onAdd}><Plus aria-hidden /> Add Monthly Work</Button>}
      </div>
      {jobs.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">No monthly work yet.</p>
      ) : (
        <ul className="divide-y">
          {jobs.map((m) => (
            <li key={m.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 p-3 text-sm">
              <div className="w-48 shrink-0">
                <p className="font-medium">{ordinal(Number(m.starts_on.slice(8, 10)))} of the month</p>
                <p className="text-xs text-muted-foreground">Next {shortDay(m.next_day)}, {clock(m.time)}</p>
              </div>
              <div className="min-w-48 flex-1">
                <p className="whitespace-pre-wrap break-words">{m.note}</p>
                <p className="text-xs text-muted-foreground">{[m.order_no, m.client_name, m.area, m.remarks].filter(Boolean).join(" · ")}</p>
              </div>
              {canEdit && (
                <div className="flex items-center gap-1">
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Edit this monthly work" onClick={() => onEdit(m)}><Pencil className="h-3.5 w-3.5" /></Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Stop this monthly work" disabled={stop.isPending} onClick={() => { if (askConfirm("Stop this monthly work? What is already on your day sheet stays.")) stop.mutate(m.id); }}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Text that opens for typing on a click. Enter or leaving it saves; Escape puts it back. */
function EditText({ value, label, editable, max = 2000, onSave, children }: { value: string; label: string; editable: boolean; max?: number; onSave: (v: string) => Promise<void>; children?: React.ReactNode }) {
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  const editing = text !== null;
  useEffect(() => {
    if (editing) box.current?.focus();
  }, [editing]);
  const save = async () => {
    if (cancelled.current || text === null || saving) return;
    if (text.trim() === value.trim()) return setText(null);
    setSaving(true);
    try {
      await onSave(text.trim());
      setText(null);
    } catch (err) {
      toast.error(friendlyError(err, "Could not save it"));
    } finally {
      setSaving(false);
    }
  };
  if (editing)
    return (
      <Textarea
        ref={box}
        value={text}
        rows={2}
        maxLength={max}
        aria-label={label}
        disabled={saving}
        className="min-h-[52px] text-sm"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          // Elsewhere Enter leaves the box (hooks/useKeyboardNav.ts), and leaving it saves.
          if (e.key === "Enter" && !e.shiftKey && isTouch()) {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") {
            cancelled.current = true;
            setText(null);
          }
        }}
      />
    );
  const open = () => {
    cancelled.current = false;
    setText(value);
  };
  return (
    <div className="min-w-0">
      {editable ? (
        <button type="button" onClick={open} aria-label={`${value ? "Edit" : "Add"} ${label.toLowerCase()}`} className="-mx-1 w-full rounded px-1 py-0.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {value ? <span className="whitespace-pre-wrap break-words">{value}</span> : <span className="text-xs text-primary">Add {label.toLowerCase()}</span>}
        </button>
      ) : (
        <span className="whitespace-pre-wrap break-words">{value || "–"}</span>
      )}
      {children}
    </div>
  );
}

const localInput = (iso: string | null) => (iso ? format(new Date(iso), "yyyy-MM-dd'T'HH:mm") : "");

/** A manual job, with a reminder when one is wanted; or monthly work, from its first day on. */
function JobDialog({ entry, monthly, repeat = false, day, onClose, onSaved }: { entry: Entry | null; monthly: Monthly | null; repeat?: boolean; day: string; onClose: () => void; onSaved: () => void }) {
  const from = entry ?? monthly;
  const [every, setEvery] = useState(repeat || !!monthly);
  const [f, setF] = useState({
    note: from?.note ?? "",
    order_no: from?.order_no ?? "",
    client_name: from?.client_name ?? "",
    area: from?.area ?? "",
    remarks: from?.remarks ?? "",
    remind_at: localInput(entry?.remind_at ?? null),
    starts_on: monthly?.next_day ?? todayIst(),
    time: monthly?.time ?? "09:00",
  });
  const put = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((c) => ({ ...c, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => {
      const data: Record<string, unknown> = {
        note: f.note.trim(), order_no: f.order_no.trim() || null, client_name: f.client_name.trim() || null, area: f.area.trim() || null, remarks: f.remarks.trim() || null,
      };
      if (every) {
        data.time = f.time;
        // Left out when unchanged: a month shorter than the 31st shows its last day here.
        if (f.starts_on !== monthly?.next_day) data.starts_on = f.starts_on;
        return monthly ? apiFetch(`/day-sheets/monthly/${monthly.id}`, { method: "PATCH", data }) : apiFetch("/day-sheets/monthly", { method: "POST", data });
      }
      // Left out when unchanged, so an old reminder that has gone off does not block the edit.
      if (f.remind_at !== localInput(entry?.remind_at ?? null)) data.remind_at = f.remind_at ? new Date(f.remind_at).toISOString() : null;
      return entry ? apiFetch(`/day-sheets/${entry.id}`, { method: "PATCH", data }) : apiFetch("/day-sheets", { method: "POST", data: { ...data, day } });
    },
    onSuccess: () => {
      toast.success(from ? "Job saved" : every ? "Monthly work added" : "Job added to your day sheet");
      onSaved();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save it")),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (f.note.trim() && !save.isPending) save.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{from ? "Edit" : "Add"} {every ? "monthly work" : from ? "job" : "a job"}</DialogTitle>
          <DialogDescription>{every ? "It goes on your day sheet on the same day every month, and you are reminded that day." : entry ? "Change the job or its reminder." : `It goes on the day sheet of ${shortDay(day)} and stays there until you complete it.`}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="ds-note">Work details *</Label>
            <Textarea id="ds-note" value={f.note} onChange={put("note")} maxLength={2000} required autoFocus className="min-h-[70px]" placeholder="e.g. Call the store manager about the site visit" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5"><Label htmlFor="ds-order">Order No</Label><Input id="ds-order" value={f.order_no} onChange={put("order_no")} maxLength={60} /></div>
            <div className="grid gap-1.5"><Label htmlFor="ds-client">Client</Label><Input id="ds-client" value={f.client_name} onChange={put("client_name")} maxLength={200} /></div>
            <div className="grid gap-1.5"><Label htmlFor="ds-area">Area</Label><Input id="ds-area" value={f.area} onChange={put("area")} maxLength={200} /></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="ds-remarks">Remarks</Label><Input id="ds-remarks" value={f.remarks} onChange={put("remarks")} maxLength={1000} /></div>
          {!from && (
            <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
              <Checkbox checked={every} onCheckedChange={(v) => setEvery(v === true)} /> Repeat every month
            </label>
          )}
          {every ? (
            <div className="grid gap-1.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5"><Label htmlFor="ds-first">{monthly ? "Next date *" : "First date *"}</Label><Input id="ds-first" type="date" required min={todayIst()} value={f.starts_on} onChange={put("starts_on")} /></div>
                <div className="grid gap-1.5"><Label htmlFor="ds-time">Remind me at *</Label><Input id="ds-time" type="time" required value={f.time} onChange={put("time")} /></div>
              </div>
              {DAY_RE.test(f.starts_on) && (
                <p className="text-xs text-muted-foreground">
                  Repeats on the {ordinal(Number((monthly && f.starts_on === monthly.next_day ? monthly.starts_on : f.starts_on).slice(8, 10)))} of every month. A month without that date uses its last day.
                </p>
              )}
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="ds-remind">Remind me on</Label>
              <Input id="ds-remind" type="datetime-local" value={f.remind_at} onChange={put("remind_at")} className="sm:w-64" />
              <p className="text-xs text-muted-foreground">You get a notification at this time if the job is not completed. Leave it blank for no reminder.</p>
            </div>
          )}
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!f.note.trim() || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />} {from ? "Save" : every ? "Add Monthly Work" : "Add Job"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
