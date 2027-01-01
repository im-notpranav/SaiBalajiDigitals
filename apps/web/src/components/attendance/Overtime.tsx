import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Check, Loader2, Moon, X } from "lucide-react";
import { toast } from "sonner";
import {
  OT_STATUS_LABELS,
  addDays,
  apiErrorMessage,
  decideOvertime,
  editOvertime,
  fetchOvertime,
  formatMinutes,
  todayIST,
  type OvertimeEntry,
  type OvertimeStatus,
} from "@/api/allocation";
import { SENT_BACK, AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { StaffSelect } from "@/components/allocation/StaffSelect";
import { useTableTools } from "@/components/common/TableTools";
import { TableStateRow } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { Side, dayName } from "./Attendance";

const ALL = "__all__";

const statusStyles: Record<OvertimeStatus, string> = {
  PENDING: "bg-warning/15 text-warning-foreground border-warning/30",
  APPROVED: "bg-success/15 text-success border-success/30",
  REJECTED: "bg-muted text-muted-foreground border-border line-through",
};
const pill = "inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium";

const jobOf = (e: OvertimeEntry) => (e.user.role ? roleLabel(e.user.role) : (e.user.job ?? "Not in the CRM"));

/** What the approver should notice about an entry before deciding it. */
function Flags({ entry: e }: { entry: OvertimeEntry }) {
  const flags = [
    e.missed_logout && (e.login?.out_corrected ? "Logout entered" : "Missed logout"),
    e.login && !e.login.tracked && "Not tracked",
    e.login?.day_off && "Day off",
    e.edited_at && !e.login?.out_corrected && "Hours changed",
    e.from_punches && "Office machine",
    !e.login && !e.from_punches && "Typed in",
  ].filter(Boolean) as string[];
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <span key={f} className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", f === "Missed logout" || f === "Not tracked" ? "bg-brand-orange/15 text-brand-orange" : "bg-info/10 text-info")}>
          {f}
        </span>
      ))}
    </span>
  );
}

/**
 * Overtime made by field staff's own overtime login and logout (owner, 2026-12-27), or by anyone's
 * punches on the office machine (2027-01-01). The Production Manager approves it, with the Admin as backup; Cost Control sees approved entries only. A row
 * opens the photos, places and work details.
 */
export function OvertimeRegister() {
  const role = useAuth().user?.role;
  const costControl = role === "COST_CONTROL_MANAGER";
  const today = todayIST();
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState<string>(ALL);
  const [person, setPerson] = useState<number | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const qc = useQueryClient();

  /** Typed-in entries from before stay the Admin's to decide. */
  const mayDecide = (e: OvertimeEntry) => e.status === "PENDING" && (role === "ADMIN" || (role === "OPERATION_MANAGER" && (!!e.login || e.from_punches)));

  const filters = { from, to, status: status === ALL ? undefined : status, user_id: person ? String(person) : undefined };
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["overtime", "list", filters], queryFn: () => fetchOvertime(filters), refetchInterval: 60_000 });
  const t = useTableTools(
    data?.entries,
    {
      Date: { date: (e) => e.work_date },
      Person: (e) => e.user.name,
      Role: jobOf,
      Status: (e) => (e.sent_back ? SENT_BACK.label : OT_STATUS_LABELS[e.status]),
    },
    { more: (e) => `${e.user.emp_code} ${e.remarks ?? ""}`, placeholder: "Search person, code or work" },
  );
  const pendingIds = t.rows.filter(mayDecide).map((e) => e.id);
  // Only what is on the screen counts as ticked: a row the search hides is never approved unseen.
  const selected = ticked.filter((id) => pendingIds.includes(id));
  const canTick = role === "ADMIN" || role === "OPERATION_MANAGER";

  const approve = useMutation({
    mutationFn: () => decideOvertime(selected, "APPROVED"),
    onSuccess: (r) => {
      toast.success(`${r.entries.length} approved`);
      setTicked([]);
      qc.invalidateQueries({ queryKey: ["overtime"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the decision")),
  });

  const totals = data?.totals;
  const cards = costControl
    ? [["Entries", totals ? String(totals.entries) : "–"], ["Approved hours", totals ? formatMinutes(totals.approved_minutes) : "–"]]
    : [
        ["Entries", totals ? String(totals.entries) : "–"],
        ["Waiting for approval", totals ? String(totals.pending) : "–"],
        ["Approved hours", totals ? formatMinutes(totals.approved_minutes) : "–"],
        ["Hours waiting", totals ? formatMinutes(totals.pending_minutes) : "–"],
      ];

  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value]) => (
          <div key={label} className="surface-panel p-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
            <div className="mt-1 text-xl font-bold tabular-nums">{value}</div>
          </div>
        ))}
      </div>

      <div className="surface-panel mb-4 flex flex-wrap items-end gap-3 p-3">
        {!costControl && (
          <label className="grid w-full gap-1 text-xs text-muted-foreground sm:w-64">
            Person
            <StaffSelect value={person} onChange={setPerson} allowAll />
          </label>
        )}
        <label className="grid gap-1 text-xs text-muted-foreground">
          From
          <Input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="w-40" />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          To
          <Input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="w-40" />
        </label>
        {!costControl && (
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="w-44" aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All statuses</SelectItem>
              {(Object.keys(OT_STATUS_LABELS) as OvertimeStatus[]).map((s) => <SelectItem key={s} value={s}>{OT_STATUS_LABELS[s]}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>

      {selected.length > 0 && (
        <div data-actions="" className="surface-panel mb-3 flex flex-wrap items-center gap-2 border-primary/30 p-3 text-sm">
          <span className="font-medium">{selected.length} selected</span>
          <Button size="sm" className="ml-auto" disabled={approve.isPending} onClick={() => approve.mutate()}>
            <Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve
          </Button>
        </div>
      )}

      <div className="surface-panel overflow-x-auto">
        <div className="border-b p-3">{t.bar}</div>
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {canTick && (
                <TableHead className="w-10">
                  <Checkbox aria-label="Select all waiting" checked={pendingIds.length > 0 && selected.length === pendingIds.length} disabled={!pendingIds.length} onCheckedChange={(c) => setTicked(c ? pendingIds : [])} />
                </TableHead>
              )}
              <TableHead>Date{t.filter("Date")}</TableHead>
              <TableHead>Person{t.filter("Person")}{t.filter("Role")}</TableHead>
              <TableHead>In and out</TableHead>
              <TableHead>Counts</TableHead>
              <TableHead>Work done</TableHead>
              <TableHead>Status{t.filter("Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || (error && !data) || t.rows.length === 0 ? (
              <TableStateRow
                colSpan={canTick ? 7 : 6}
                loading={isLoading}
                error={error && !data ? error : undefined}
                onRetry={() => refetch()}
                empty={{ title: t.narrowed ? "Nothing matches. Clear the search or a filter." : costControl ? "No approved overtime in these dates." : "No overtime in these dates." }}
              />
            ) : (
              t.rows.map((e) => (
                <TableRow key={e.id} data-focus={e.id} {...rowOpen(() => setOpenId(e.id))}>
                  {canTick && (
                    <TableCell>
                      <Checkbox
                        aria-label={`Select ${e.user.name}`}
                        disabled={!mayDecide(e)}
                        checked={selected.includes(e.id)}
                        onCheckedChange={(c) => setTicked((s) => (c ? [...s, e.id] : s.filter((x) => x !== e.id)))}
                      />
                    </TableCell>
                  )}
                  <TableCell className="whitespace-nowrap">{dayName(e.work_date)}</TableCell>
                  <TableCell>
                    <div className="font-medium">{e.user.name}</div>
                    <div className="text-xs text-muted-foreground">{jobOf(e)} · {e.user.emp_code}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm tabular-nums">
                    {e.login ? `${format(new Date(e.login.in_at), "h:mm a")} – ${e.login.out_at ? format(new Date(e.login.out_at), "h:mm a") : "no logout"}` : `${e.start_time} – ${e.end_time}`}
                    {e.past_midnight && (
                      <span className="ml-1.5 inline-flex items-center gap-0.5 rounded bg-muted px-1 text-[10px] text-muted-foreground" title="Ran past midnight">
                        <Moon className="h-3 w-3" aria-hidden /> +1
                      </span>
                    )}
                    <Flags entry={e} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-semibold tabular-nums">{e.duration}</TableCell>
                  <TableCell className="max-w-[16rem]">
                    <div className="line-clamp-2 text-sm">{e.remarks || "—"}</div>
                    {e.reject_reason && <div className="text-xs text-destructive">{e.sent_back ? SENT_BACK.label : "Rejected"}: {e.reject_reason}</div>}
                  </TableCell>
                  <TableCell>
                    <span className={cn(pill, e.sent_back ? SENT_BACK.cls : statusStyles[e.status])}>{e.sent_back ? SENT_BACK.label : OT_STATUS_LABELS[e.status]}</span>
                    {e.decider && <div className="mt-0.5 text-xs text-muted-foreground">by {e.decider.name}</div>}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <OvertimeDialog entry={data?.entries.find((e) => e.id === openId) ?? null} mayDecide={mayDecide} onClose={() => setOpenId(null)} />
    </>
  );
}

type Mode = "logout" | "hours" | null;

/** One overtime with its photos, places and work, and what this person may do with it. */
function OvertimeDialog({ entry: e, mayDecide, onClose }: { entry: OvertimeEntry | null; mayDecide: (e: OvertimeEntry) => boolean; onClose: () => void }) {
  return (
    <Dialog open={!!e} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        {e && <OvertimeDetail key={e.id} entry={e} mayDecide={mayDecide(e)} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function OvertimeDetail({ entry: e, mayDecide, onClose }: { entry: OvertimeEntry; mayDecide: boolean; onClose: () => void }) {
  const isAdmin = useAuth().user?.role === "ADMIN";
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>(null);
  const [answering, setAnswering] = useState<Answer | null>(null);
  const [reason, setReason] = useState("");
  const [outAt, setOutAt] = useState(e.login ? format(new Date(e.login.out_at ?? new Date(e.login.in_at).getTime() + 3_600_000), "yyyy-MM-dd'T'HH:mm") : "");
  const [h, setH] = useState(String(Math.floor(e.minutes / 60)));
  const [m, setM] = useState(String(e.minutes % 60));
  const minutes = Number(h || 0) * 60 + Number(m || 0);

  const done = (text: string) => {
    qc.invalidateQueries({ queryKey: ["overtime"] });
    qc.invalidateQueries({ queryKey: ["attendance"] });
    toast.success(text);
  };
  const decide = useMutation({
    mutationFn: (no?: string) => decideOvertime([e.id], no ? "REJECTED" : "APPROVED", no, answering === "back"),
    onSuccess: (_, no) => {
      done(no ? answered(answering!, e.user.name) : "Overtime approved");
      onClose();
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the decision")),
  });
  const edit = useMutation({
    mutationFn: () => editOvertime(e.id, { reason: reason.trim(), ...(mode === "logout" ? { out_at: new Date(outAt).toISOString() } : { minutes }) }),
    onSuccess: (r) => {
      done(`Now counts ${r.duration}`);
      setMode(null);
      setReason("");
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the change")),
  });
  const busy = decide.isPending || edit.isPending;
  const canLogout = mayDecide && !!e.login && e.missed_logout;
  const canHours = isAdmin && e.status !== "REJECTED";
  const valid = reason.trim().length >= 3 && (mode === "logout" ? !!outAt : /^\d*$/.test(h + m) && Number(m || 0) < 60 && minutes >= 1 && minutes <= 480);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{e.user.name}</DialogTitle>
        <DialogDescription>
          Overtime on {dayName(e.work_date)} · counts <strong className="text-foreground">{e.duration}</strong>
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn(pill, e.sent_back ? SENT_BACK.cls : statusStyles[e.status])}>{e.sent_back ? SENT_BACK.label : OT_STATUS_LABELS[e.status]}{e.decider ? ` by ${e.decider.name}` : ""}</span>
        <Flags entry={e} />
      </div>
      {e.login ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {(["in", "out"] as const).map((kind) => (
            <div key={kind} className="grid content-start gap-2">
              <Side entry={{ ...e.login!, user: { name: e.user.name } }} kind={kind} />
              <p className="rounded-lg bg-muted/40 p-3 text-sm">{(kind === "in" ? e.login!.in_details : e.login!.out_details) ?? "No work details"}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-lg bg-muted/40 p-3 text-sm">
          {e.from_punches ? "From the office machine" : "Typed in by a manager"}: {e.start_time} to {e.end_time}. {e.remarks}
        </p>
      )}
      {e.missed_logout && !e.login?.out_corrected && <p className="text-sm text-brand-orange">No logout within 12 hours, so 1 hour is counted.</p>}
      {e.edit_reason && <p className="text-sm text-muted-foreground">Changed by {e.editor?.name ?? "a manager"}: {e.edit_reason}</p>}
      {e.reject_reason && <p className="text-sm text-destructive">{e.sent_back ? SENT_BACK.label : "Rejected"}: {e.reject_reason}</p>}

      {mode && (
        <form
          id="ot-form"
          className="grid gap-3 rounded-xl border bg-muted/20 p-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (valid && !busy) edit.mutate();
          }}
        >
          {mode === "logout" && (
            <div className="grid gap-1.5">
              <Label htmlFor="ot-out">Real logout time</Label>
              <Input id="ot-out" type="datetime-local" required value={outAt} onChange={(ev) => setOutAt(ev.target.value)} className="max-w-xs" />
            </div>
          )}
          {mode === "hours" && (
            <div className="flex items-end gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="ot-h">Hours</Label>
                <Input id="ot-h" inputMode="numeric" className="w-20" value={h} onChange={(ev) => setH(ev.target.value.trim())} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="ot-m">Minutes</Label>
                <Input id="ot-m" inputMode="numeric" className="w-20" value={m} onChange={(ev) => setM(ev.target.value.trim())} />
              </div>
              <span className="pb-2.5 text-xs text-muted-foreground">8 hours at most</span>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="ot-reason">Reason</Label>
            <Textarea id="ot-reason" rows={2} maxLength={300} autoFocus value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder={`${e.user.name} is told this`} />
          </div>
        </form>
      )}
      <DialogFooter className="flex-wrap gap-2 sm:space-x-0">
        {mode ? (
          <>
            <Button variant="outline" disabled={busy} onClick={() => setMode(null)}>Back</Button>
            <Button type="submit" form="ot-form" disabled={!valid || busy}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              Save
            </Button>
          </>
        ) : (
          <>
            {canLogout && <Button variant="ghost" onClick={() => setMode("logout")}>Enter the logout time</Button>}
            {canHours && <Button variant="ghost" onClick={() => setMode("hours")}>Change the hours</Button>}
            {mayDecide && (
              <>
                <Button variant="outline" disabled={busy} onClick={() => setAnswering("reject")}>
                  <X className="mr-1.5 h-4 w-4" aria-hidden /> Reject
                </Button>
                {e.user.id && <SendBackButton disabled={busy} onClick={() => setAnswering("back")} />}
                <Button disabled={busy} onClick={() => decide.mutate(undefined)}>
                  {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Check className="mr-1.5 h-4 w-4" aria-hidden />} Approve
                </Button>
              </>
            )}
          </>
        )}
      </DialogFooter>
      {answering && <AnswerDialog how={answering} what="this overtime" who={e.user.name} busy={busy} onSend={(note) => decide.mutate(note)} onClose={() => setAnswering(null)} />}
    </>
  );
}
