import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, MapPin, Pencil, Users } from "lucide-react";
import { toast } from "sonner";
import { JOB_EDITABLE, formatJobDates, jobPlace, setVendorJobStatus, type WorkJob } from "@/api/allocation";
import { ClientName } from "@/components/common/ClientName";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { JobStatusBadge, SendBackButton, teamLine } from "./JobBits";

/** One field job as its CSM sees it. A sub vendor has no login, so the CSM starts and completes it. */
export function CsmJobCard({ job, onEdit }: { job: WorkJob; onEdit?: () => void }) {
  const qc = useQueryClient();
  const move = useMutation({
    mutationFn: (status: "STARTED" | "COMPLETED") => setVendorJobStatus(job.id, status),
    onSuccess: (_saved, status) => {
      toast.success(status === "STARTED" ? "Job started" : "Job completed", { description: "The Production Manager is told." });
      qc.invalidateQueries({ queryKey: ["csm-jobs"] });
    },
    onError: (e) => toast.error("Couldn't update the job", { description: friendlyError(e) }),
  });
  return (
    <article data-focus={job.id} className="surface-panel grid content-start gap-2 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono font-semibold">{job.order?.order_no ?? job.custom_name ?? "No order yet"}</div>
          {job.order && (
            <div className="truncate text-xs text-muted-foreground">
              <ClientName name={job.order.client_name} />
            </div>
          )}
        </div>
        <JobStatusBadge status={job.status} flag={job.field_flag} flagReason={job.field_flag_reason} />
      </div>
      <p className="break-words text-sm">
        {job.work_details ?? <span className="text-muted-foreground">No work details yet.</span>}
      </p>
      <dl className="grid gap-1 text-sm text-muted-foreground">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 shrink-0" />
          {formatJobDates(job.start_date, job.end_date)}
        </div>
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 shrink-0" />
          {jobPlace(job) ?? "Location not set"}
        </div>
        <div className="flex items-start gap-2">
          <Users className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">
            {teamLine(job)}
          </span>
        </div>
      </dl>
      {job.status === "HOLD" && job.field_flag_reason && <p className="text-xs text-destructive">Team says: {job.field_flag_reason}</p>}
      {job.sub_vendor && (job.status === "ASSIGNED" || job.status === "STARTED") && (
        <Button size="sm" className="justify-self-start rounded-xl" disabled={move.isPending} onClick={() => move.mutate(job.status === "ASSIGNED" ? "STARTED" : "COMPLETED")}>
          {job.status === "ASSIGNED" ? "Mark started" : "Mark completed"}
        </Button>
      )}
      {onEdit && job.mine !== false && JOB_EDITABLE.includes(job.status) && (
        <div>
          <Button size="sm" variant="outline" className="rounded-xl" onClick={onEdit}>
            <Pencil className="mr-1.5 h-3.5 w-3.5" /> Update job
          </Button>
        </div>
      )}
      {job.status === "COMPLETED" && job.mine !== false && (
        <div>
          <SendBackButton job={job} asCsm />
        </div>
      )}
    </article>
  );
}
