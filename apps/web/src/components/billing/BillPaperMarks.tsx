import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { saveBillPapers, type Papers } from "@/api/creditNotes";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/** The second copy the client signs, and the GRN of a client who gives one (owner, 2026-12-30). */

const day = (d: string) => format(new Date(`${d}T00:00:00`), "dd MMM yyyy");

/** Both papers in one line, with the ones still to come in orange. */
export function PapersLine({ of: p, className }: { of: Papers; className?: string }) {
  const late = "font-medium text-orange-700 dark:text-orange-400";
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      {p.second_copy_on ? <span>2nd copy {day(p.second_copy_on)}</span> : <span className={late}>2nd copy pending</span>}
      {p.grn_needed && (p.grn_received_on ? <span>{" · "}GRN {p.grn_no ? `${p.grn_no}, ` : ""}{day(p.grn_received_on)}</span> : <span className={late}>{" · "}GRN pending{p.grn_no ? ` (${p.grn_no})` : ""}</span>)}
    </p>
  );
}

/** For one bill, everything; for many at once, only what is ticked changes. */
export function BillPapersDialog({ ids, title, now, onClose, onSaved }: { ids: number[]; title: string; now?: Papers; onClose: () => void; onSaved?: () => void }) {
  const qc = useQueryClient();
  const today = format(new Date(), "yyyy-MM-dd");
  const many = !now;
  const [copy, setCopy] = useState(many || !!now.second_copy_on);
  const [copyOn, setCopyOn] = useState(now?.second_copy_on ?? today);
  const [needed, setNeeded] = useState(now?.grn_needed ?? false);
  const [came, setCame] = useState(!!now?.grn_received_on);
  const [cameOn, setCameOn] = useState(now?.grn_received_on ?? today);
  const [no, setNo] = useState(now?.grn_no ?? "");
  const save = useMutation({
    mutationFn: () =>
      saveBillPapers(
        ids,
        many
          ? { ...(copy ? { second_copy_on: copyOn } : {}), ...(needed ? { grn_needed: true, ...(came ? { grn_received_on: cameOn } : {}) } : {}) }
          : { second_copy_on: copy ? copyOn : null, ...(needed ? { grn_needed: true, grn_no: no.trim() || null, grn_received_on: came ? cameOn : null } : { grn_needed: false }) },
      ),
    onSuccess: ({ count }) => {
      toast.success(count === 1 ? "Saved" : `${count} bills saved`);
      // The lists and the order too: their 2nd Copy Pending tag goes with the paper.
      for (const key of ["order-credits", "billing-bills", "register", "order", "orders", "payment-orders", "billing-to-bill", "bill-requests"]) void qc.invalidateQueries({ queryKey: [key] });
      onSaved?.();
      onClose();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const ready = (!many || copy || needed) && (!copy || !!copyOn) && (!(needed && came) || !!cameOn);
  const box = "flex items-center gap-2.5 text-sm font-medium";
  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{many ? "Tick what came. Anything not ticked stays as it is on each bill." : "The signed second copy, and the GRN when this client gives one."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate(); }}>
          <div className="grid gap-2 rounded-xl border p-3">
            <label className={box}><Checkbox checked={copy} onCheckedChange={(v) => setCopy(v === true)} /> 2nd copy received</label>
            {copy && <label className="grid gap-1 pl-6 text-xs font-medium">Received on<Input type="date" max={today} value={copyOn} onChange={(e) => setCopyOn(e.target.value)} required /></label>}
          </div>
          <div className="grid gap-2 rounded-xl border p-3">
            <label className={box}><Checkbox checked={needed} onCheckedChange={(v) => setNeeded(v === true)} /> {many ? "These clients give a GRN" : "This client gives a GRN"}</label>
            {needed && (
              <div className="grid gap-3 pl-6">
                {!many && <label className="grid gap-1 text-xs font-medium">GRN number (optional)<Input maxLength={60} value={no} onChange={(e) => setNo(e.target.value)} /></label>}
                <label className={box}><Checkbox checked={came} onCheckedChange={(v) => setCame(v === true)} /> GRN received</label>
                {came && <label className="grid gap-1 text-xs font-medium">Received on<Input type="date" max={today} value={cameOn} onChange={(e) => setCameOn(e.target.value)} required /></label>}
              </div>
            )}
          </div>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ready || save.isPending}>{save.isPending && <Loader2 className="animate-spin" aria-hidden />} Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
