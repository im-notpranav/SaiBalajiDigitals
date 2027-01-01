import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Inbox, Loader2, MapPin, Shirt, UserRoundX, X } from "lucide-react";
import { toast } from "sonner";
import { decideDay, fetchCsmLeaves, fetchDayRequests, type CsmLeave, type DayRequest } from "@/api/csmRequests";
import { AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { useWaitingAttendance, WaitingAttendance } from "@/components/attendance/Requests";
import { ClientName } from "@/components/common/ClientName";
import { ReviewDialog } from "@/components/common/ReviewDialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { between, LeavePill, shortDay } from "./bits";
import { CoverPicker, useMoveLeave } from "./Leaves";

/** Attendance corrections and leave, CSM leave, visits and no-uniform days for the Admin to decide (owner, 2026-12-30). */
const CARD = "surface-panel flex flex-col gap-3 p-3 hover:border-primary/40 hover:bg-primary/[0.03] sm:flex-row sm:items-center sm:p-4";
const taken = (r: DayRequest) => `${r.taken_this_month ?? 0} no-uniform ${r.taken_this_month === 1 ? "day" : "days"} allowed already in that month`;
const canApprove = (l: CsmLeave) => l.status === "WITH_ADMIN" || (l.urgent && (l.status === "WITH_COVER" || l.status === "COVER_REFUSED"));

export function OtherApprovals() {
  const qc = useQueryClient();
  const days = useQuery({ queryKey: ["csm-days", "waiting"], queryFn: () => fetchDayRequests({ view: "waiting" }), refetchInterval: 60_000 });
  const leaves = useQuery({ queryKey: ["csm-leaves", "waiting"], queryFn: () => fetchCsmLeaves("waiting"), refetchInterval: 60_000 });
  const attendance = useWaitingAttendance();
  const [day, setDay] = useState<{ r: DayRequest; how?: Answer } | null>(null);
  const [leave, setLeave] = useState<{ l: CsmLeave; how?: Answer } | null>(null);
  const decide = useMutation({
    mutationFn: (v: { r: DayRequest; note?: string; how?: Answer }) => decideDay(v.r.id, v.how ?? "approve", v.note),
    onSuccess: (_, v) => {
      toast.success(v.how ? answered(v.how, v.r.user.name) : `Approved. ${v.r.user.name} has been told.`);
      setDay(null);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
    onSettled: () => ["csm-days", "csm-attendance", "admin-waiting", "approvals"].forEach((key) => void qc.invalidateQueries({ queryKey: [key] })),
  });
  const move = useMoveLeave(() => setLeave(null));
  if (days.isPending || leaves.isPending || attendance.isPending) return <LoadingState />;
  if (!days.data || !leaves.data || !attendance.data) return <ErrorState error={days.error ?? leaves.error ?? attendance.error} onRetry={() => { void days.refetch(); void leaves.refetch(); void attendance.refetch(); }} />;
  if (!days.data.requests.length && !leaves.data.leaves.length && !attendance.data.requests.length) return <EmptyState icon={Inbox} title="Nothing waiting" description="Attendance corrections, leave, visits and no-uniform days show here." />;
  const buttons = (yes: () => void, no: (how: Answer) => void) => (
    <div data-actions="" className="flex shrink-0 flex-wrap gap-2">
      <Button size="sm" variant="outline" className="flex-1 sm:flex-none" disabled={decide.isPending || move.isPending} onClick={() => no("reject")}><X aria-hidden /> Reject</Button>
      <SendBackButton size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending || move.isPending} onClick={() => no("back")} />
      <Button size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending || move.isPending} onClick={yes}><Check aria-hidden /> Approve</Button>
    </div>
  );
  return (
    <div className="grid gap-2">
      <WaitingAttendance rows={attendance.data.requests} />
      <ul className="grid gap-2">
        {leaves.data.leaves.map((l) => {
          const { className, ...opens } = rowOpen(() => setLeave({ l }));
          return (
            <li key={`l${l.id}`} data-row="" data-focus={`leave-${l.id}`} {...opens} className={cn(CARD, className)}>
              <UserRoundX className="h-5 w-5 shrink-0 text-violet-600 dark:text-violet-300" aria-hidden />
              <div className="min-w-0 flex-1 text-sm">
                <p className="flex flex-wrap items-center gap-2"><strong>Leave: {l.user.name}</strong>{l.urgent && <span className="rounded bg-orange-600 px-1.5 py-0.5 text-xs text-white">Urgent</span>}<LeavePill of={l} /></p>
                <p>{between(l)}. {l.status === "WITH_ADMIN" ? `${l.cover?.name} accepted to cover.` : l.status === "COVER_REFUSED" ? `${l.cover?.name} cannot cover it.` : `${l.cover?.name} has not answered yet.`}</p>
                <p className="as-typed break-words text-xs text-muted-foreground">{l.reason}</p>
              </div>
              {buttons(() => setLeave({ l }), (how) => setLeave({ l, how }))}
            </li>
          );
        })}
        {days.data.requests.map((r) => {
          const { className, ...opens } = rowOpen(() => setDay({ r }));
          const Icon = r.kind === "VISIT" ? MapPin : Shirt;
          return (
            <li key={`d${r.id}`} data-row="" data-focus={`day-${r.id}`} {...opens} className={cn(CARD, className)}>
              <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden />
              <div className="min-w-0 flex-1 text-sm">
                <p><strong>{r.kind_name}: {r.user.name}</strong></p>
                <p>{shortDay(r.day)}. {r.kind === "VISIT" ? <><ClientName name={r.client_name ?? ""} />, {r.area}</> : `${taken(r)}.`}</p>
                <p className="as-typed break-words text-xs text-muted-foreground">{r.reason}</p>
              </div>
              {buttons(() => decide.mutate({ r }), (how) => setDay({ r, how }))}
            </li>
          );
        })}
      </ul>
      {day && !day.how && (
        <ReviewDialog
          open
          title={`${day.r.kind_name}: ${day.r.user.name}`}
          facts={[["Date", shortDay(day.r.day)], ["Client", day.r.client_name], ["Area", day.r.area], ["This month", day.r.kind === "NO_UNIFORM" && taken(day.r)], ["Reason", <span className="as-typed">{day.r.reason}</span>]]}
          busy={decide.isPending}
          onApprove={() => decide.mutate({ r: day.r })}
          onReject={() => setDay({ r: day.r, how: "reject" })}
          onSendBack={() => setDay({ r: day.r, how: "back" })}
          onClose={() => setDay(null)}
        />
      )}
      {day?.how && <AnswerDialog how={day.how} what="this request" who={day.r.user.name} busy={decide.isPending} onClose={() => setDay(null)} onSend={(note) => decide.mutate({ r: day.r, note, how: day.how })} />}
      {leave && !leave.how && <ApproveLeave key={leave.l.id} l={leave.l} busy={move.isPending} onAnswer={(how) => setLeave({ l: leave.l, how })} onClose={() => setLeave(null)} onApprove={(cover_id) => move.mutate({ id: leave.l.id, how: "approve", cover_id })} />}
      {leave?.how && <AnswerDialog how={leave.how} what="this leave" who={leave.l.user.name} busy={move.isPending} onClose={() => setLeave(null)} onSend={(note) => move.mutate({ id: leave.l.id, how: leave.how!, note })} />}
    </div>
  );
}

/** The cover can be changed here, and has to be when the first CSM refused. */
function ApproveLeave({ l, busy, onApprove, onAnswer, onClose }: { l: CsmLeave; busy: boolean; onApprove: (cover?: number) => void; onAnswer: (how: Answer) => void; onClose: () => void }) {
  const pick = l.status !== "WITH_ADMIN";
  const [cover, setCover] = useState<number | null>(l.status === "COVER_REFUSED" ? null : l.cover_id);
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Leave of {l.user.name}</DialogTitle>
          <DialogDescription>{between(l)}</DialogDescription>
        </DialogHeader>
        <p className="as-typed rounded-lg bg-muted/50 px-3 py-2 text-sm">{l.reason}</p>
        {pick ? (
          <>
            <p className="text-sm">{l.status === "COVER_REFUSED" ? <>{l.cover?.name} refused{l.cover_note && <>: <span className="as-typed">{l.cover_note}</span></>}. Pick who covers the work.</> : `${l.cover?.name} has not answered yet. This leave is urgent, so you can approve it now.`}</p>
            {canApprove(l) && <CoverPicker from={l.from_date} to={l.to_date} userId={l.user_id} value={cover} not={l.status === "COVER_REFUSED" ? l.cover_id : null} onChange={setCover} />}
          </>
        ) : (
          <p className="text-sm"><strong>{l.cover?.name}</strong> accepted to cover. They get this CSM's orders and clients on these days only.</p>
        )}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" disabled={busy} onClick={() => onAnswer("reject")}><X aria-hidden /> Reject</Button>
          <SendBackButton disabled={busy} onClick={() => onAnswer("back")} />
          <Button disabled={busy || !canApprove(l) || (pick && !cover)} onClick={() => onApprove(pick ? cover! : undefined)}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />} Approve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
