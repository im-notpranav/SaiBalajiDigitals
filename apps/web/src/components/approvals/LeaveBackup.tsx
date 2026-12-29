import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff, Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { JobStatusBadge } from "@/components/allocation/JobBits";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FIELD_ROLE_LABELS, apiErrorMessage, decideLeave, fetchLeave, formatJobDates, todayIST, type LeaveJobClash, type LeaveRecord } from "@/api/allocation";

/**
 * Field staff leave for the Admin to decide when the Production Manager is away (owner,
 * 2026-12-29). It is the Production Manager's work, so nothing counts it for the Admin.
 */
export function LeaveBackup() {
  const qc = useQueryClient();
  const today = todayIST();
  const { data, isPending, error, refetch } = useQuery({ queryKey: ["leave", "pending"], queryFn: () => fetchLeave({ status: "PENDING" }), refetchInterval: 60_000 });
  const [rejecting, setRejecting] = useState<LeaveRecord | null>(null);
  const [reason, setReason] = useState("");
  const [clash, setClash] = useState<{ leave: LeaveRecord; jobs: LeaveJobClash[] } | null>(null);

  const decide = useMutation({
    mutationFn: (v: { leave: LeaveRecord; reason?: string; anyway?: boolean }) =>
      decideLeave(v.leave.id, v.reason ? { status: "REJECTED", reason: v.reason } : { status: "APPROVED", acknowledge_jobs: !!v.anyway }),
    onSuccess: (saved, v) => {
      toast.success(`Leave ${v.reason ? "rejected" : "approved"} for ${saved.user.name}`);
      setClash(null);
      setRejecting(null);
      void qc.invalidateQueries({ queryKey: ["work-jobs"] });
    },
    onError: (err: unknown, v) => {
      const jobs = (err as { response?: { data?: { job_conflicts?: unknown } } })?.response?.data?.job_conflicts;
      if (Array.isArray(jobs)) return setClash({ leave: v.leave, jobs: jobs as LeaveJobClash[] });
      toast.error(apiErrorMessage(err, v.reason ? "Could not reject the leave" : "Could not approve the leave"));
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
            <div data-actions="" className="flex shrink-0 gap-2">
              <Button size="sm" variant="outline" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => { setReason(""); setRejecting(l); }}><X className="mr-1.5 h-4 w-4" aria-hidden /> Reject</Button>
              <Button size="sm" className="flex-1 sm:flex-none" disabled={decide.isPending} onClick={() => decide.mutate({ leave: l })}><Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve</Button>
            </div>
          </li>
        ))}
      </ul>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && !decide.isPending && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this leave request?</DialogTitle>
            <DialogDescription>{rejecting && `${rejecting.user.name}, ${formatJobDates(rejecting.from_date, rejecting.to_date)}. They are told, with this reason.`}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim().length < 2) return void toast.error("Say why it is rejected.");
              decide.mutate({ leave: rejecting!, reason: reason.trim() });
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="leave-backup-reason">Why it is rejected *</Label>
              <Textarea id="leave-backup-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={decide.isPending} onClick={() => setRejecting(null)}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={decide.isPending}>{decide.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Reject</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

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
