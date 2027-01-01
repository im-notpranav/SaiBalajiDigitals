import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { approveChangeRequest, rejectChangeRequest, sendBackOrderAsk, type QueueRow } from "@/api/changeRequests";
import { decideOrderAdjustment, setItemLossRemark } from "@/api/orders";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";

export type DecideAction = "approve" | Answer;
/** Printing cannot be taken back, so a line already printing is approved or rejected. */
export const canSendBack = (row: QueueRow) => !row.redo?.begun;

/**
 * Approve, send back or reject one change a CSM asked for, whatever it is: a change request, a
 * whole-order Extra / Less Amount, or a line remark. Used by the queue and the compare page.
 */
export function DecideDialog({
  row,
  action: opened,
  onClose,
  onDecided,
}: {
  row: QueueRow;
  action: DecideAction;
  onClose: () => void;
  onDecided?: () => void;
}) {
  const qc = useQueryClient();
  /** Reject or Send back in the approve window turns it into that window, which asks for the words. */
  const [action, setAction] = useState(opened);
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState(row.amount != null ? String(row.amount) : "");
  const approve = action === "approve";

  const decide = useMutation({
    mutationFn: async (text: string) => {
      const trimmed = text.trim();
      if (action === "back") {
        return row.source === "change" ? rejectChangeRequest(row.id, trimmed, true) : sendBackOrderAsk(row.source, row.id, trimmed);
      }
      if (row.source === "change") {
        return approve ? approveChangeRequest(row.id, trimmed) : rejectChangeRequest(row.id, trimmed);
      }
      if (row.source === "adjustment") {
        return decideOrderAdjustment(row.order.id, row.id, {
          action,
          amount: approve ? Number(amount) : undefined,
          note: trimmed || null,
          only_waiting: true,
        });
      }
      // A line remark: confirming saves the same remark as the admin; rejecting clears it.
      return setItemLossRemark(
        row.order.id,
        row.id,
        approve
          ? { remarks: row.kind, remarks_other_text: row.reason || null, decision_note: trimmed || null, only_waiting: true }
          : { remarks: null, decision_note: trimmed, only_waiting: true },
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["change-requests"] });
      qc.invalidateQueries({ queryKey: ["order"] });
      qc.invalidateQueries({ queryKey: ["orders"] });
      qc.invalidateQueries({ queryKey: ["admin-waiting"] });
      toast.success(action === "approve" ? "Approved. The CSM has been told." : answered(action, row.requester?.name));
      onClose();
      onDecided?.();
    },
    onError: (e) => toast.error(approve ? "Not approved" : "Not saved", { description: friendlyError(e) }),
  });

  const asked = row.reason && row.kind !== "OTHER" && (
    <p className="whitespace-pre-wrap rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
      <span className="font-semibold">Reason{row.requester ? ` from ${row.requester.name}` : ""}:</span> <span className="as-typed">{row.reason}</span>
    </p>
  );
  if (action !== "approve")
    return (
      <AnswerDialog key={action} how={action} what={`${row.label} on ${row.order.order_no}`} who={row.requester?.name} busy={decide.isPending} onSend={(text) => decide.mutate(text)} onClose={onClose}>
        <p className="line-clamp-4 whitespace-pre-wrap text-sm">{row.summary}</p>
        {asked}
        {row.redo && (
          <p className="text-xs text-muted-foreground">
            {row.redo.begun
              ? "Printing has begun, so the new line stays on the order as wasted and is not billed."
              : "The new line is removed. The old line stays as it is."}
          </p>
        )}
      </AnswerDialog>
    );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Approve {row.label} · {row.order.order_no}
          </DialogTitle>
          <DialogDescription className="whitespace-pre-wrap">{row.summary}</DialogDescription>
        </DialogHeader>
        {asked}
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (row.source === "adjustment" && !(Number(amount) > 0)) return void toast.error("Enter the amount.");
            decide.mutate(note);
          }}
        >
          {row.source === "adjustment" && (
            <div className="space-y-1.5">
              <Label htmlFor="decide-amount">Amount (₹), change it if needed</Label>
              <Input id="decide-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
              {row.amount != null && Number(amount) !== row.amount && <p className="text-xs text-muted-foreground">Asked for {inr(row.amount)}.</p>}
            </div>
          )}
          {row.redo && (
            <p className="text-xs text-muted-foreground">
              {row.redo.kind === "WARRANTY"
                ? "The new line is printed and fitted free. The old line and the bill stay as they are."
                : "The original becomes a loss. The replacement is billed at its own price. A change to a closed order’s total reopens it for Accounts."}
            </p>
          )}
          {row.source === "change" && row.kind === "CANCEL_ORDER" && <p className="text-xs text-muted-foreground">The order is cancelled at once and its work stops. Nothing is billed.</p>}
          {row.source === "change" && row.kind === "LINE_EDIT" && (
            <p className="text-xs text-muted-foreground">
              The lines change exactly as asked and are marked Revised. To use other figures, send it back with a note, or approve and then edit the order.
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="decide-note">Note to the CSM (optional)</Label>
            <Textarea id="decide-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </div>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={decide.isPending} onClick={() => setAction("reject")}>
              <X className="mr-1.5 h-4 w-4" aria-hidden /> Reject
            </Button>
            {canSendBack(row) && <SendBackButton disabled={decide.isPending} onClick={() => setAction("back")} />}
            <Button type="submit" disabled={decide.isPending}>
              {decide.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Approve
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
