import { useMutation } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { stopRepeating, type RepeatingJob } from "@/api/daySheets";
import { useShortClient } from "@/components/common/ClientName";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { clock, shortDay } from "./days";

/** The person's repeating jobs (owner, 2026-12-26 and 2027-01-01): each comes back on its days, with a reminder. */
export function RepeatingJobs({ jobs, canEdit, onAdd, onEdit, onChanged }: { jobs: RepeatingJob[]; canEdit: boolean; onAdd: () => void; onEdit: (m: RepeatingJob) => void; onChanged: () => void }) {
  const short = useShortClient();
  const stop = useMutation({
    mutationFn: stopRepeating,
    onSuccess: () => {
      toast.success("Repeating job stopped");
      onChanged();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not stop it")),
  });
  return (
    <section className="surface-panel mt-4 overflow-hidden" aria-labelledby="repeating-jobs">
      <div className="flex flex-wrap items-center gap-2 border-b p-2.5">
        <h2 id="repeating-jobs" className="min-w-0 flex-1 text-sm font-semibold">Repeating Jobs <span className="font-normal text-muted-foreground">{jobs.length || ""}</span></h2>
        {canEdit && <Button size="sm" variant="outline" onClick={onAdd}><Plus aria-hidden /> Add Repeating Job</Button>}
      </div>
      {jobs.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">No repeating jobs yet.</p>
      ) : (
        <ul className="divide-y">
          {jobs.map((m) => (
            <li key={m.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="as-typed line-clamp-2 break-words" title={m.note}>{m.note}</p>
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{m.repeat_text}</span> · Next {shortDay(m.next_day)}, {clock(m.time)}
                  {m.given_by_name && <span className="text-primary"> · Given By {m.given_by_name}</span>}
                  {[m.order_no, short(m.client_name), m.area, m.remarks].filter(Boolean).map((x, i) => <span key={i} className="as-typed"> · {x}</span>)}
                </p>
              </div>
              {canEdit && (
                <div className="flex shrink-0 items-center" data-actions>
                  {/* One that was given keeps its details. */}
                  {!m.batch && <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Edit this repeating job" onClick={() => onEdit(m)}><Pencil className="h-3.5 w-3.5" aria-hidden /></Button>}
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Stop this repeating job" title="Stop it" disabled={stop.isPending} onClick={() => { if (askConfirm("Stop this repeating job? What is already on your day sheet stays.")) stop.mutate(m.id); }}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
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
