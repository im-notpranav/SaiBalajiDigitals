import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { fetchGivenJobs, withdrawGiven, type GivenBatch, type GivenState } from "@/api/daySheets";
import { useShortClient } from "@/components/common/ClientName";
import { ErrorState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { useBranchPick } from "@/lib/branch";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { istDay, shortDay } from "./days";

const STATES: { key: GivenState; label: string; look: string }[] = [
  { key: "pending", label: "Pending", look: "bg-brand-orange/15 text-brand-orange" },
  { key: "done", label: "Completed", look: "bg-success/15 text-success" },
  { key: "deleted", label: "Deleted", look: "bg-muted text-muted-foreground" },
];
const FIRST = 5;

/** What was given, and who has completed, deleted or still has each (owner, 2027-01-01). An Accountant sees what they gave themself (owner, 2027-01-02). */
export function JobsGiven({ canWithdraw, onChanged }: { canWithdraw: boolean; onChanged: () => void }) {
  const { data, error, refetch } = useQuery({ queryKey: ["day-sheets", "given"], queryFn: fetchGivenJobs });
  const [all, setAll] = useState(false);
  const { branch } = useBranchPick();
  const withdraw = useMutation({
    mutationFn: withdrawGiven,
    onSuccess: () => {
      toast.success("Job withdrawn");
      onChanged();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not withdraw it")),
  });
  const batches = data?.batches ?? [];
  if (error) return <ErrorState className="mt-4" error={error} onRetry={() => refetch()} />;
  if (!batches.length) return null;
  const ask = (b: GivenBatch) => {
    const from = branch ? `everyone in ${branch.name}` : "everyone";
    if (askConfirm(`Withdraw this job from ${from} who has not completed it?${b.next_day ? " It also stops repeating." : ""}`)) withdraw.mutate(b.batch);
  };
  return (
    <section className="surface-panel mt-4 overflow-hidden" aria-labelledby="jobs-given">
      <h2 id="jobs-given" className="border-b p-2.5 text-sm font-semibold">Jobs Given <span className="font-normal text-muted-foreground">{batches.length}</span></h2>
      <ul className="divide-y">
        {(all ? batches : batches.slice(0, FIRST)).map((b) => <Batch key={b.batch} b={b} busy={withdraw.isPending} onWithdraw={canWithdraw ? () => ask(b) : undefined} />)}
      </ul>
      {batches.length > FIRST && (
        <div className="border-t p-1.5 text-center">
          <Button size="sm" variant="ghost" onClick={() => setAll((a) => !a)}>{all ? "Show Fewer" : `Show All ${batches.length}`}</Button>
        </div>
      )}
    </section>
  );
}

function Batch({ b, busy, onWithdraw }: { b: GivenBatch; busy: boolean; onWithdraw?: () => void }) {
  const short = useShortClient();
  const [open, setOpen] = useState(false);
  const of = (s: GivenState) => b.people.filter((p) => p.state === s);
  return (
    <li className="px-3 py-1.5 text-sm">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <p className={cn("as-typed break-words", !open && "truncate")}>{b.note}</p>
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            {STATES.map((s) => of(s.key).length > 0 && <span key={s.key} className={cn("rounded-full px-1.5 py-px text-[11px] font-medium", s.look)}>{of(s.key).length} {s.label}</span>)}
            <span>{b.repeat ?? shortDay(b.day)}{b.next_day && `, next ${shortDay(b.next_day)}`}</span>
          </p>
        </div>
        {onWithdraw && (of("pending").length > 0 || b.next_day) && (
          <Button size="sm" variant="ghost" className="h-8 shrink-0 px-2 text-xs" disabled={busy} aria-label="Withdraw this job" onClick={onWithdraw}><Undo2 aria-hidden /> <span className="hidden sm:inline">Withdraw</span></Button>
        )}
        <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-expanded={open} aria-label={open ? "Hide who it went to" : "Show who it went to"} onClick={() => setOpen((o) => !o)}>
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </Button>
      </div>
      {open && (
        <div className="mb-1.5 mt-1 grid gap-2 rounded-lg bg-muted/40 p-2.5 text-xs">
          <p className="text-muted-foreground">
            Given on {shortDay(istDay(b.given_at))}{b.given_by && ` by ${b.given_by}`}{b.repeat && `, from ${shortDay(b.day)}`}
            {[b.order_no, short(b.client_name), b.area, b.remarks].filter(Boolean).map((x, i) => <span key={i} className="as-typed"> · {x}</span>)}
          </p>
          <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {STATES.flatMap((s) =>
              of(s.key).map((p) => (
                <li key={p.id}>
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 truncate font-medium">{p.name}</span>
                    <span className="truncate text-muted-foreground">{roleLabel(p.role)}</span>
                    <span className={cn("ml-auto shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium", s.look)}>{s.label}</span>
                    {b.repeat ? <span className="shrink-0 tabular-nums text-muted-foreground">{p.done} of {p.copies} done</span> : p.at && <span className="shrink-0 text-muted-foreground">{shortDay(istDay(p.at))}</span>}
                  </div>
                  {p.note && <p className="as-typed break-words text-muted-foreground">Remark: {p.note}</p>}
                </li>
              )),
            )}
          </ul>
        </div>
      )}
    </li>
  );
}
