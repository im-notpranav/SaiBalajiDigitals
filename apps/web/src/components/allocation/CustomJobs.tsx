import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2, MapPin, Pencil, Store } from "lucide-react";
import { toast } from "sonner";
import {
  FIELD_ROLE_LABELS,
  apiErrorMessage,
  approveCustomJob,
  fetchCustomJobs,
  fetchMyAreas,
  fetchMyCustomJobs,
  formatJobDates,
  rejectCustomJob,
  requestCustomJob,
  todayIST,
  type CustomJobRequest,
} from "@/api/allocation";
import { AreaNamePicker, JobDialog } from "@/components/allocation/JobDialog";
import { ReviewDialog } from "@/components/common/ReviewDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { rowOpen } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";

/** Custom job requests waiting for a decision (owner, 2026-12-27). Shared by the jobs page and the dashboard. */
export const customJobsQuery = { queryKey: ["custom-jobs"], queryFn: fetchCustomJobs, refetchInterval: 60_000 } as const;

const STATUS: Record<CustomJobRequest["status"], [string, string]> = {
  PENDING: ["Waiting for approval", "bg-warning/15 text-warning-foreground dark:text-warning"],
  APPROVED: ["Approved", "bg-success/10 text-success"],
  REJECTED: ["Not approved", "bg-destructive/10 text-destructive"],
};

/** The requests to decide, above the jobs list. Nothing shows when none waits. */
export function CustomJobQueue() {
  const qc = useQueryClient();
  const { data } = useQuery(customJobsQuery);
  const [reviewing, setReviewing] = useState<CustomJobRequest | null>(null);
  const [editing, setEditing] = useState<CustomJobRequest | null>(null);
  const [rejecting, setRejecting] = useState<CustomJobRequest | null>(null);
  const [reason, setReason] = useState("");
  const saved = (text: string) => {
    toast.success(text);
    setReviewing(null);
    setRejecting(null);
    setReason("");
    qc.invalidateQueries({ queryKey: ["custom-jobs"] });
    qc.invalidateQueries({ queryKey: ["work-jobs"] });
  };
  const approve = useMutation({
    mutationFn: (r: CustomJobRequest) => approveCustomJob(r.id),
    onSuccess: (_, r) => saved(`Approved. The job is in ${r.user.name}'s My Work.`),
    onError: (e) => toast.error(apiErrorMessage(e, "Could not approve it"), { description: "Use “Edit and approve” to change the team or the date." }),
  });
  const reject = useMutation({
    mutationFn: (r: CustomJobRequest) => rejectCustomJob(r.id, reason.trim()),
    onSuccess: (_, r) => saved(`Rejected. ${r.user.name} is told why.`),
    onError: (e) => toast.error(apiErrorMessage(e, "Could not reject it")),
  });
  const waiting = data?.waiting ?? [];
  return (
    <>
      {waiting.length > 0 && (
        <section className="mb-4 rounded-xl border border-brand-orange/40 bg-brand-orange/5 p-4" aria-labelledby="custom-jobs-waiting">
          <h2 id="custom-jobs-waiting" className="mb-3 font-semibold">Custom jobs waiting for approval · {waiting.length}</h2>
          <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {waiting.map((r) => {
              const open = rowOpen(() => setReviewing(r));
              return (
                <li key={r.id} data-focus={r.id} role="button" {...open} className={cn("flex items-center gap-3 rounded-xl border bg-card p-3 transition-colors hover:border-brand-orange/60", open.className)}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{r.name}</span>
                    <span className="block truncate text-sm text-muted-foreground"><NameText>{r.area.name}</NameText> · {formatJobDates(r.work_date, r.work_date)}</span>
                    <span className="block truncate text-xs text-muted-foreground">{r.user.name}, {FIELD_ROLE_LABELS[r.user.role]}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <ReviewDialog
        open={!!reviewing}
        title={reviewing?.name ?? ""}
        description="Approving puts the job in this person's My Work."
        facts={
          reviewing
            ? [
                ["Area", reviewing.area.name],
                ["Date", formatJobDates(reviewing.work_date, reviewing.work_date)],
                ["Asked by", `${reviewing.user.name}, ${FIELD_ROLE_LABELS[reviewing.user.role]}`],
                ["Work", reviewing.work_details ?? "Not given"],
              ]
            : []
        }
        extra={
          <Button variant="ghost" disabled={approve.isPending} onClick={() => { setEditing(reviewing); setReviewing(null); }}>
            <Pencil className="mr-1.5 h-4 w-4" aria-hidden /> Edit and approve
          </Button>
        }
        busy={approve.isPending}
        onApprove={() => approve.mutate(reviewing!)}
        onReject={() => { setRejecting(reviewing); setReviewing(null); }}
        onClose={() => setReviewing(null)}
      />
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.name}?</DialogTitle>
            <DialogDescription>{rejecting?.user.name} is told, with this reason.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="custom-reject">Reason</Label>
            <Textarea id="custom-reject" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button variant="destructive" disabled={reason.trim().length < 3 || reject.isPending} onClick={() => reject.mutate(rejecting!)}>
              {reject.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <JobDialog open={!!editing} request={editing} onClose={() => setEditing(null)} />
    </>
  );
}

/** Field staff: ask for a job that has no order, and see what became of the last ones. */
export function MyCustomJobs() {
  const [asking, setAsking] = useState(false);
  const { data } = useQuery({ queryKey: ["my", "custom-jobs"], queryFn: fetchMyCustomJobs, refetchInterval: 120_000 });
  // An approved one is in the job list. Those waiting stay here, and a refusal for a few days.
  const recent = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const shown = (data?.requests ?? []).filter((r) => r.status === "PENDING" || (r.status === "REJECTED" && (r.decided_at ?? "") > recent));
  return (
    <section className="mb-4 rounded-xl border border-primary/30 bg-primary/5 p-4" aria-label="Custom jobs">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Store className="h-6 w-6" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Custom job</span>
          <span className="block text-sm text-muted-foreground">Work with no order number. Start it after the Production Manager approves.</span>
        </span>
        <Button className="h-12 w-full px-6 text-base sm:w-auto" onClick={() => setAsking(true)}>Ask for a job</Button>
      </div>
      {shown.length > 0 && (
        <ul className="mt-3 grid gap-2 border-t border-primary/20 pt-3">
          {shown.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 text-sm">
              <span className="min-w-0">
                <span className="block font-medium">{r.name}</span>
                <span className="block text-xs text-muted-foreground"><MapPin className="mr-1 inline h-3 w-3" aria-hidden /><NameText>{r.area.name}</NameText> · {formatJobDates(r.work_date, r.work_date)}</span>
                {r.reject_reason && <span className="block text-xs text-destructive">Reason: {r.reject_reason}</span>}
              </span>
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", STATUS[r.status][1])}>{STATUS[r.status][0]}</span>
            </li>
          ))}
        </ul>
      )}
      <RequestDialog open={asking} onClose={() => setAsking(false)} />
    </section>
  );
}

function RequestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const today = todayIST();
  const blank = { name: "", area_name: "", work_details: "", work_date: today };
  const [form, setForm] = useState(blank);
  const { data: areas } = useQuery({ queryKey: ["my", "areas"], queryFn: fetchMyAreas, enabled: open, staleTime: 300_000 });
  const send = useMutation({
    mutationFn: () => requestCustomJob({ ...form, name: form.name.trim(), work_details: form.work_details.trim() || null }),
    onSuccess: () => {
      toast.success("Sent to the Production Manager");
      qc.invalidateQueries({ queryKey: ["my", "custom-jobs"] });
      setForm(blank);
      onClose();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not send it")),
  });
  const valid = form.name.trim().length >= 2 && !!form.area_name && form.work_date >= today;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Ask for a custom job</DialogTitle>
          <DialogDescription>You are told when it is approved. The job then shows in My Work.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !send.isPending) send.mutate();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="cj-name">Store name</Label>
            <Input id="cj-name" className="h-11" maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="grid gap-2">
            <Label>Area</Label>
            <AreaNamePicker names={areas?.areas ?? []} value={form.area_name} placeholder="Pick the area" onChange={(area_name) => setForm({ ...form, area_name })} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cj-date">Date</Label>
            <Input id="cj-date" type="date" className="h-11" min={today} value={form.work_date} onChange={(e) => setForm({ ...form, work_date: e.target.value })} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cj-work">Work details <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="cj-work" rows={3} maxLength={500} value={form.work_details} onChange={(e) => setForm({ ...form, work_details: e.target.value })} />
          </div>
          <Button type="submit" className="h-12 text-base" disabled={!valid || send.isPending}>
            {send.isPending && <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden />} Send for approval
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
