import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { CalendarOff, Check, Clock, Loader2, PencilLine, X } from "lucide-react";
import { toast } from "sonner";
import type { StaffDay, StaffPerson } from "@/api/attendance";
import { askAttendance, decideAttendance, fetchWaitingAttendance, personOf, type AttendanceAsk, type AttendanceRequest } from "@/api/attendanceRequests";
import type { Again } from "@/api/sentBack";
import { AnswerDialog, answered, SENT_BACK, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import { ReviewDialog } from "@/components/common/ReviewDialog";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Panel } from "@/components/reports/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { timesSaid } from "./DayParts";
import { DecidedBy } from "./DecidedBy";
import { PermissionDialog, type PermissionKind } from "./Permission";
import { kindOf } from "./day-kinds";

/**
 * Corrections of a day, and leave of office staff (owner, 2027-01-01): the forms to ask on (the one
 * for permission to be late or leave early is in Permission.tsx), a
 * person's own list, and what waits for the Admin. Everyone asks; only the Admin approves.
 */

const KIND = { TIMES: "Time correction", FULL_DAY: "Count as present", LEAVE: "Leave", LATE: "Late permission", EARLY: "Early permission" } as const;
const isPermission = (kind: AttendanceRequest["kind"]): kind is PermissionKind => kind === "LATE" || kind === "EARLY";
const short = (day: string) => format(new Date(`${day}T00:00:00`), "EEE, dd MMM yyyy");
const time = (iso: string | null) => (iso ? format(new Date(iso), "h:mm a") : "none");
const hhmm = (iso: string | null | undefined) => (iso ? format(new Date(iso), "HH:mm") : "");
const dates = (r: AttendanceRequest) => (r.day === r.to_day ? short(r.day) : `${short(r.day)} to ${short(r.to_day)}, ${r.days} days`);
const asksFor = (r: AttendanceRequest) => (r.kind === "TIMES" ? `In ${time(r.in_at)}, out ${time(r.out_at)}` : KIND[r.kind]);

/** Everything a request or its answer can change. */
const refresh = (qc: QueryClient) => {
  for (const key of ["attendance", "payroll", "my-pay", "csm-attendance", "admin-waiting", "approvals", "pending-tasks", "my-requests"]) void qc.invalidateQueries({ queryKey: [key] });
};
export function useAsk(onDone: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: askAttendance,
    onSuccess: ({ request: r }) => {
      if (r.status === "APPROVED") toast.success(r.kind === "LEAVE" ? "Leave recorded" : isPermission(r.kind) ? "Permission given" : "Day corrected");
      else toast.success("Sent to the Admin", { description: "You are told when it is decided." });
      refresh(qc);
      onDone();
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
}

/* ------------------------------------------------------------------ asking */

interface FormProps {
  day: string;
  /** The day as it counts now. */
  now?: Pick<StaffDay, "in_at" | "out_at" | "status"> | null;
  /** Someone else's day. Without it, the signed-in person's own. */
  who?: Pick<StaffPerson, "key" | "user_id">;
  /** One sent back: the form opens as it was filled in. */
  back?: Again<"attendance">;
  /** What to correct at first. */
  first?: "TIMES" | "FULL_DAY";
  onDone: () => void;
}

function CorrectionForm({ day, now, who, back, first, onDone }: FormProps) {
  const admin = useAuth().user?.role === "ADMIN" && !!who;
  const had = { in: hhmm(now?.in_at), out: hhmm(now?.out_at) };
  const [kind, setKind] = useState<"TIMES" | "FULL_DAY">(back?.ask.kind === "FULL_DAY" ? "FULL_DAY" : (first ?? "TIMES"));
  const [inAt, setIn] = useState(back?.ask.in_time || had.in);
  const [outAt, setOut] = useState(back?.ask.out_time || had.out);
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const ask = useAsk(onDone);
  const canFull = back?.ask.kind === "FULL_DAY" || now?.status === "HALF_DAY" || now?.status === "ABSENT" || now?.status === "OVERTIME" || (!!now && !now.status && !now.in_at);
  const times = kind === "TIMES";
  const ok = reason.trim().length >= 3 && (!times || (!!inAt && !!outAt && (!!back || inAt !== had.in || outAt !== had.out)));
  const send = () => {
    const base = { day, reason: reason.trim(), return_id: back?.id, ...(who && personOf(who)) };
    // A time left as it was is not sent, so that it keeps its seconds.
    const body: AttendanceAsk = times ? { kind, ...base, ...((back || inAt !== had.in) && { in_time: inAt }), ...((back || outAt !== had.out) && { out_time: outAt }) } : { kind, ...base };
    ask.mutate(body);
  };
  return (
    <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (ok && !ask.isPending) send(); }}>
      {canFull && <ViewTabs label="What to correct" views={[{ key: "TIMES", label: "Right times" }, { key: "FULL_DAY", label: "Count as present" }]} value={kind} onChange={setKind} />}
      {times ? (
        <div className="grid grid-cols-2 gap-3">
          <label className="grid gap-1 text-xs font-medium">Time in<Input type="time" required value={inAt} onChange={(e) => setIn(e.target.value)} /></label>
          <label className="grid gap-1 text-xs font-medium">Time out<Input type="time" required value={outAt} onChange={(e) => setOut(e.target.value)} /></label>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">The times stay as they are, and the day counts as present in full.</p>
      )}
      <label className="grid gap-1 text-xs font-medium">Reason<Textarea rows={2} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <Button type="submit" className="justify-self-end" disabled={!ok || ask.isPending}>{ask.isPending && <Loader2 className="animate-spin" aria-hidden />} {admin ? "Save" : "Ask the Admin"}</Button>
    </form>
  );
}

/** In a day's own window: what was asked or corrected, and the way to ask. `start` opens the form at once. */
export function CorrectDay({ day, who, start, onDone }: { day: StaffDay; who?: Pick<StaffPerson, "key" | "user_id">; start?: boolean; onDone: () => void }) {
  const role = useAuth().user?.role;
  const [open, setOpen] = useState<"TIMES" | "FULL_DAY" | null>(start ? "TIMES" : null);
  const [permit, setPermit] = useState<PermissionKind | null>(null);
  const mayAsk = !who || role === "ADMIN" || role === "COST_CONTROL_MANAGER";
  const blank = !day.status && !day.day_off && day.employed && day.day < format(new Date(), "yyyy-MM-dd");
  // Nothing to correct on leave, on a day off without work, or on a day to come.
  const can = mayAsk && !day.asked && (!!day.in_at || !!day.out_at || day.status === "ABSENT" || !!day.corrected || blank);
  if (day.asked) return <p className="flex items-center gap-2 rounded-lg bg-orange-500/10 px-3 py-2 text-sm"><Clock className="h-4 w-4 shrink-0 text-orange-600" aria-hidden /> A request for this day waits for the Admin.</p>;
  if (!can) return null;
  if (open) return <section aria-label="Correct this day" className="rounded-xl border bg-muted/20 p-3"><CorrectionForm day={day.day} now={day} who={who} first={open} onDone={onDone} /></section>;
  const admin = who && role === "ADMIN";
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => setOpen("TIMES")}><PencilLine aria-hidden /> {admin ? "Correct this day" : "Ask the Admin to correct this day"}</Button>
      {(day.status === "HALF_DAY" || day.status === "ABSENT") && <Button variant="outline" onClick={() => setOpen("FULL_DAY")}><Check aria-hidden /> {admin ? "Count as present" : "Ask to count as present"}</Button>}
      {day.late && day.late_no !== null && !day.late_permit && <Button variant="outline" onClick={() => setPermit("LATE")}><Clock aria-hidden /> {admin ? "Permit the late login" : "Ask for late permission"}</Button>}
      {day.early && day.late_no !== null && !day.early_permit && <Button variant="outline" onClick={() => setPermit("EARLY")}><Clock aria-hidden /> {admin ? "Permit the early logout" : "Ask for early permission"}</Button>}
      {permit && <PermissionDialog kind={permit} day={day.day} who={who} onClose={() => { setPermit(null); onDone(); }} />}
    </div>
  );
}

/** The same form in a window of its own. */
export function CorrectionDialog({ name, onDone, ...form }: FormProps & { name: string | null }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onDone()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{name ? `Correct the day of ${name}` : "Correct my day"}</DialogTitle>
          <DialogDescription>{[short(form.day), (form.now?.in_at || form.now?.out_at) && `now in ${time(form.now.in_at)}, out ${time(form.now.out_at)}`].filter(Boolean).join(", ")}</DialogDescription>
        </DialogHeader>
        {form.back && <SentBackNote back={form.back} asked />}
        <CorrectionForm {...form} onDone={onDone} />
      </DialogContent>
    </Dialog>
  );
}

/** Leave of office staff. Field staff and CSMs have a Leave page of their own. */
export function AskOfficeLeave({ who, name, back, onClose }: { who?: Pick<StaffPerson, "key" | "user_id">; name?: string | null; back?: Again<"attendance">; onClose: () => void }) {
  const admin = useAuth().user?.role === "ADMIN" && !!who;
  const today = format(new Date(), "yyyy-MM-dd");
  const [from, setFrom] = useState(back?.ask.day ?? today);
  const [to, setTo] = useState(back?.ask.to_day ?? today);
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const ask = useAsk(onClose);
  const ok = !!from && to >= from && reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !ask.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{name ? `Leave of ${name}` : "Ask for leave"}</DialogTitle>
          <DialogDescription>{admin ? "It counts as soon as you save it." : "The Admin approves it. A day without a punch and without approved leave is absent."}</DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} asked />}
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !ask.isPending) ask.mutate({ kind: "LEAVE", day: from, to_day: to, reason: reason.trim(), return_id: back?.id, ...(who && personOf(who)) }); }}>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1 text-xs font-medium">First day<Input type="date" required value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
            <label className="grid gap-1 text-xs font-medium">Last day<Input type="date" required min={from} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          <label className="grid gap-1 text-xs font-medium">Reason<Textarea rows={2} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={ask.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ok || ask.isPending}>{ask.isPending && <Loader2 className="animate-spin" aria-hidden />} {admin ? "Save" : "Ask the Admin"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Working days that say nothing, one or a run of them: at work, or on leave. */
export function SettleDays({ who, name, from: first, to: last, onClose }: { who: Pick<StaffPerson, "key" | "user_id">; name: string; from: string; to: string; onClose: () => void }) {
  const admin = useAuth().user?.role === "ADMIN";
  const [kind, setKind] = useState<"FULL_DAY" | "LEAVE">("FULL_DAY");
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(last);
  const [reason, setReason] = useState("");
  const ask = useAsk(onClose);
  const ok = from >= first && to <= last && to >= from && reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !ask.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Nothing recorded for {name}</DialogTitle>
          <DialogDescription>{admin ? "It counts as soon as you save it." : "The Admin approves it."} Sundays and holidays in between stay days off.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !ask.isPending) ask.mutate({ kind, day: from, to_day: to, reason: reason.trim(), ...personOf(who) }); }}>
          <ViewTabs label="What these days were" views={[{ key: "FULL_DAY", label: "At work" }, { key: "LEAVE", label: "On leave" }]} value={kind} onChange={setKind} />
          {first !== last && (
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-xs font-medium">First day<Input type="date" required min={first} max={last} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label className="grid gap-1 text-xs font-medium">Last day<Input type="date" required min={from} max={last} value={to} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
          )}
          <label className="grid gap-1 text-xs font-medium">Reason<Textarea rows={2} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={ask.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ok || ask.isPending}>{ask.isPending && <Loader2 className="animate-spin" aria-hidden />} {admin ? "Save" : "Ask the Admin"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One sent back, on the form it was asked on. */
export function AttendanceAgain({ back, onClose }: { back: Again<"attendance">; onClose: () => void }) {
  const { user_id, number, name } = back.ask;
  const who = user_id || number ? { key: number ?? `u${user_id}`, user_id } : undefined;
  if (isPermission(back.ask.kind)) return <PermissionDialog kind={back.ask.kind} who={who} name={name} back={back} onClose={onClose} />;
  return back.ask.kind === "LEAVE" ? <AskOfficeLeave who={who} name={name} back={back} onClose={onClose} /> : <CorrectionDialog name={name} day={back.ask.day} who={who} back={back} onDone={onClose} />;
}

/* ------------------------------------------------------------------ a person's own list */

const PILL = { PENDING: ["Waiting for the Admin", SENT_BACK.cls], APPROVED: ["Approved", "border-success/30 bg-success/10 text-success"], REJECTED: ["Rejected", "border-destructive/30 bg-destructive/10 text-destructive"], CANCELLED: ["Cancelled", "border-muted bg-muted text-muted-foreground"] } as const;

export function MyAttendanceRequests({ rows, today }: { rows: AttendanceRequest[]; today: string }) {
  const qc = useQueryClient();
  const drop = useMutation({
    mutationFn: (id: number) => decideAttendance(id, "cancel"),
    onSuccess: () => toast.success("Request withdrawn"),
    onError: (e) => toast.error("Not withdrawn", { description: friendlyError(e) }),
    onSettled: () => refresh(qc),
  });
  if (!rows.length) return null;
  return (
    <Panel title="Corrections, leave and permissions" description="What was asked for this month. The Admin approves it." className="[&_h3]:text-base">
      <ul className="divide-y">
        {rows.map((r) => {
          const [label, look] = r.sent_back ? [SENT_BACK.label, SENT_BACK.cls] : PILL[r.status];
          return (
            <li key={r.id} data-focus={`att-${r.id}`} className="flex flex-wrap items-center gap-3 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-56">
                <strong>{asksFor(r)}</strong> <span className="text-muted-foreground">{dates(r)}</span>
                <span className="as-typed block text-xs text-muted-foreground">{r.reason}</span>
                <DecidedBy of={r} />
              </span>
              <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", look)}>{label}</span>
              {(r.status === "PENDING" || (r.status === "APPROVED" && (r.kind === "LEAVE" || isPermission(r.kind)) && r.day > today)) && (
                <Button size="sm" variant="outline" disabled={drop.isPending} onClick={() => askConfirm("Withdraw this request?") && drop.mutate(r.id)}>Withdraw</Button>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/* ------------------------------------------------------------------ what waits for the Admin */

export const useWaitingAttendance = (enabled = true) => useQuery({ enabled, queryKey: ["attendance", "requests", "waiting"], queryFn: fetchWaitingAttendance, refetchInterval: 60_000 });

/** Cost Control sees the same list and cannot decide. */
export function WaitingAttendance({ rows }: { rows: AttendanceRequest[] }) {
  const qc = useQueryClient();
  const role = useAuth().user?.role;
  const decides = role === "ADMIN";
  const [shown, setShown] = useState<{ r: AttendanceRequest; how?: Answer } | null>(null);
  const decide = useMutation({
    mutationFn: (v: { r: AttendanceRequest; how?: Answer; note?: string }) => decideAttendance(v.r.id, v.how ?? "approve", v.note),
    onSuccess: (_, v) => {
      toast.success(v.how ? answered(v.how, v.r.asker.name) : `Approved. ${v.r.asker.name} has been told.`);
      setShown(null);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
    onSettled: () => refresh(qc),
  });
  const nowSaid = (r: AttendanceRequest) => (r.now ? [r.now.status && kindOf(r.now.status).label, timesSaid(r.now) ?? "no punch"].filter(Boolean).join(", ") : null);
  return (
    <>
      <ul className="grid gap-2">
        {rows.map((r) => {
          const may = decides && !r.mine;
          const { className, ...opens } = rowOpen(may && (() => setShown({ r })));
          const Icon = r.kind === "LEAVE" ? CalendarOff : Clock;
          return (
            <li key={r.id} data-row="" data-focus={`att-${r.id}`} {...opens} className={cn("surface-panel flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:p-4", className && "hover:border-primary/40 hover:bg-primary/[0.03]", className)}>
              <Icon className="h-5 w-5 shrink-0 text-orange-600" aria-hidden />
              <div className="min-w-0 flex-1 text-sm">
                <p><strong>{KIND[r.kind]}: {r.name}</strong></p>
                <p>{dates(r)}{r.kind === "TIMES" && <>. <strong className="tabular-nums">{asksFor(r)}</strong></>}</p>
                {nowSaid(r) && <p className="text-xs">Now: {nowSaid(r)}</p>}
                <p className="as-typed break-words text-xs text-muted-foreground">{r.reason}{r.asker.id !== r.user_id && ` (asked by ${r.asker.name})`}</p>
              </div>
              {may ? (
                <div data-actions="" className="flex shrink-0 flex-wrap gap-2">
                  <Button size="sm" variant="outline" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => setShown({ r, how: "reject" })}><X aria-hidden /> Reject</Button>
                  <SendBackButton size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => setShown({ r, how: "back" })} />
                  <Button size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => decide.mutate({ r })}><Check aria-hidden /> Approve</Button>
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">{decides ? "Another Admin decides your own request" : "Waits for the Admin"}</span>
              )}
            </li>
          );
        })}
      </ul>
      {shown && !shown.how && (
        <ReviewDialog
          open
          title={`${KIND[shown.r.kind]}: ${shown.r.name}`}
          facts={[["Date", dates(shown.r)], ["As it is now", nowSaid(shown.r)], ["Asked for", asksFor(shown.r)], ["Asked by", shown.r.asker.name], ["Reason", <span className="as-typed">{shown.r.reason}</span>]]}
          busy={decide.isPending}
          onApprove={() => decide.mutate({ r: shown.r })}
          onReject={() => setShown({ r: shown.r, how: "reject" })}
          onSendBack={() => setShown({ r: shown.r, how: "back" })}
          onClose={() => setShown(null)}
        />
      )}
      {shown?.how && <AnswerDialog how={shown.how} what="this request" who={shown.r.asker.name} busy={decide.isPending} onClose={() => setShown(null)} onSend={(note) => decide.mutate({ r: shown.r, note, how: shown.how })} />}
    </>
  );
}
