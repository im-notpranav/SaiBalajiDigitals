import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff, Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { AnswerDialog, answered, SendBackButton, type Answer } from "./AnswerDialog";
import { JobStatusBadge } from "@/components/allocation/JobBits";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FIELD_ROLE_LABELS, apiErrorMessage, decideLeave, fetchLeave, formatJobDates, todayIST, type LeaveJobClash, type LeaveRecord } from "@/api/allocation";

/**
 * Field staff leave for the Admin to decide when the Production Manager is away (owner,
 * 2026-12-29). It is the Production Manager's work, so nothing counts it for the Admin.
 */
export function LeaveBackup() {
  const qc = useQueryClient();
  const today = todayIST();
  const { data, isPending, error, refetch } = useQuery({ queryKey: ["leave", "pending"], queryFn: () => fetchLeave({ status: "PENDING" }), refetchInterval: 60_000 });
  const [answering, setAnswering] = useState<{ leave: LeaveRecord; how: Answer } | null>(null);
  const [clash, setClash] = useState<{ leave: LeaveRecord; jobs: LeaveJobClash[] } | null>(null);

  const decide = useMutation({
    mutationFn: (v: { leave: LeaveRecord; how?: Answer; reason?: string; anyway?: boolean }) =>
      decideLeave(v.leave.id, v.how ? { status: "REJECTED", reason: v.reason, send_back: v.how === "back" } : { status: "APPROVED", acknowledge_jobs: !!v.anyway }),
    onSuccess: (saved, v) => {
      toast.success(v.how ? answered(v.how, saved.user.name) : `Leave approved for ${saved.user.name}`);
      setClash(null);
      setAnswering(null);
      void qc.invalidateQueries({ queryKey: ["work-jobs"] });
    },
    onError: (err: unknown, v) => {
      const jobs = (err as { response?: { data?: { job_conflicts?: unknown } } })?.response?.data?.job_conflicts;
      if (Array.isArray(jobs)) return setClash({ leave: v.leave, jobs: jobs as LeaveJobClash[] });
      toast.error(apiErrorMessage(err, v.how ? "Could not save your answer" : "Could not approve the leave"));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave"] }),
  });

  if (isPending) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data.leave.length) return <EmptyState icon={CalendarOff} title="No leave request waiting" description="The Production Manager decides leave. You can decide it here when they are away." />;

  return (
    <>
      <ul className="grid gap-2">
        {data.leave.map((l) => (
          <li key={l.id} data-focus={l.id} className="surface-panel flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:p-4">
            <div className="min-w-0 flex-1 text-sm">
              <div><span className="font-semibold">{l.user.name}</span> <span className="text-muted-foreground">· {FIELD_ROLE_LABELS[l.user.role]}</span></div>
              <div>
                {formatJobDates(l.from_date, l.to_date)}
                <span className="text-muted-foreground"> · {l.days} day{l.days === 1 ? "" : "s"}{l.from_date < today ? " · dates already passed" : ""}</span>
              </div>
              {l.reason && <div className="break-words text-xs text-muted-foreground">{l.reason}</div>}
            </div>
            <div data-actions="" className="flex shrink-0 flex-wrap gap-2">
              <Button size="sm" variant="outline" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => setAnswering({ leave: l, how: "reject" })}><X className="mr-1.5 h-4 w-4" aria-hidden /> Reject</Button>
              <SendBackButton size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => setAnswering({ leave: l, how: "back" })} />
              <Button size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => decide.mutate({ leave: l })}><Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve</Button>
            </div>
          </li>
        ))}
      </ul>

      {answering && (
        <AnswerDialog how={answering.how} what="this leave request" who={answering.leave.user.name} busy={decide.isPending} onSend={(reason) => decide.mutate({ ...answering, reason })} onClose={() => setAnswering(null)}>
          <p className="text-sm">{formatJobDates(answering.leave.from_date, answering.leave.to_date)}{answering.leave.reason && <>. <span className="as-typed">{answering.leave.reason}</span></>}</p>
        </AnswerDialog>
      )}

      <Dialog open={!!clash} onOpenChange={(o) => !o && !decide.isPending && setClash(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Already on jobs over these dates</DialogTitle>
            <DialogDescription>{clash && `${clash.leave.user.name} asked for ${formatJobDates(clash.leave.from_date, clash.leave.to_date)}. Approving anyway keeps them on these jobs.`}</DialogDescription>
          </DialogHeader>
          <ul className="grid gap-1.5 text-sm">
            {clash?.jobs.map((j) => (
              <li key={j.job_id} className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold">{j.order_no}</span>
                <span>{formatJobDates(j.start_date, j.end_date)}</span>
                <JobStatusBadge status={j.status} />
                <span className="text-muted-foreground">{j.work_details}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" disabled={decide.isPending} onClick={() => setClash(null)}>Not yet</Button>
            <Button disabled={decide.isPending} onClick={() => decide.mutate({ leave: clash!.leave, anyway: true })}>{decide.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Approve anyway</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
