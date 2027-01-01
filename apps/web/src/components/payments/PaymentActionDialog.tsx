import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiErrorMessage } from "@/api/allocation";
import { PAYMENT_STATUS_LABELS, formatRupees, payeeName, paymentAction, type PaymentActionName, type PaymentAttachment, type PaymentRequest } from "@/api/payments";
import { useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { BankSelect } from "./Banks";
import { RequestFields, draftFrom, payeeText, qrOfDraft, readDraft, type QrChoice, type RequestDraft } from "./PaymentBits";

export const ACTION_LABELS: Record<PaymentActionName, string> = {
  APPROVE: "Approve",
  REJECT: "Reject",
  RETURN: "Send Back",
  RESUBMIT: "Correct and Send Again",
  CANCEL: "Withdraw Request",
  MARK_PAID: "Mark paid",
  CLOSE: "Close",
};

/** Confirm an action, collecting what it needs: a reason, the bank, or corrections. */
export function PaymentActionDialog({
  request,
  action,
  attachments,
  toCorrect,
  onClose,
}: {
  request: PaymentRequest;
  action: PaymentActionName | null;
  /** The files on it, when it may be corrected here: they can change too. */
  attachments?: PaymentAttachment[];
  /** What the reviewer wrote when it came back, kept in sight while it is corrected. */
  toCorrect?: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [bank, setBank] = useState<number | null>(null);
  const [draft, setDraft] = useState<RequestDraft>(draftFrom(request));
  const [error, setError] = useState<string | null>(null);
  const me = useAuth().user?.id;
  const byName = !!request.payee && request.payee.id == null;
  const paidTo = request.payee ?? request.requester;
  /** Who can be paid on a QR: someone given by name, or field staff on their saved one. */
  const qr: QrChoice | undefined = byName
    ? { kind: "photo", name: payeeName(request), kept: request.qr }
    : paidTo.role !== "CSM"
      ? { kind: "saved", name: paidTo.name, qr: request.saved_qr, own: paidTo.id === me }
      : undefined;

  useEffect(() => {
    if (!action) return;
    setNote("");
    setBank(null);
    setDraft(draftFrom(request));
    setError(null);
    // Only when the window opens: saving a QR in it reloads the request, and must not undo what was typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, request.id]);

  const run = useMutation({
    mutationFn: async (data: Record<string, unknown>) =>
      paymentAction(request.id, action!, action === "RESUBMIT" ? { ...data, qr: await qrOfDraft(draft, qr) } : data),
    onSuccess: (res) => {
      toast.success(
        `Request on ${res.request.order.order_no}: ${PAYMENT_STATUS_LABELS[res.request.status]}`,
      );
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error && !("response" in err) ? err.message : apiErrorMessage(err, "That did not work")),
  });

  if (!action) return null;
  const picksBank = action === "APPROVE" && request.status === "CCM_REVIEW";
  /** Money left over, or overspent: closing says how it was settled. */
  const balance = action === "CLOSE" ? (request.expense.balance ?? 0) : 0;
  const reasonRequired = request.fallback_reason_required || balance !== 0 ||
    action === "REJECT" || action === "RETURN";
  /** The bill it still needs before it can go again. */
  const held = action === "RESUBMIT" ? request.blocked_actions?.RESUBMIT : undefined;
  /** Someone given by name may still have no number: Cost Control enters it when paying. */
  const numberOptional = byName;
  // Asking for more, or a new payee, takes a request that was sent back to the start (GAP-D02).
  const read = action === "RESUBMIT" ? readDraft(draft, qr, numberOptional) : null;
  const restartsReview =
    request.status !== "REJECTED" &&
    !!read &&
    "input" in read &&
    (read.input.amount > request.amount + 0.005 ||
      read.input.upi_method !== request.upi_method ||
      read.input.upi_id !== request.upi_id ||
      !!draft.qr_file ||
      (read.input.upi_method === "QR" && !!request.qr?.changed));

  const submit = () => {
    setError(null);
    if (action === "RESUBMIT" && read) {
      if ("error" in read) return setError(read.error);
      return run.mutate({ ...read.input, note: note.trim() || null });
    }
    if (picksBank && !bank) return setError("Choose the bank this is paid from.");
    if (reasonRequired && !note.trim()) return setError(balance ? "Say how the balance was settled." : action === "RETURN" ? "Write what needs to be corrected." : "Give a reason.");
    run.mutate({ note: note.trim() || null, ...(picksBank ? { bank_id: bank } : {}), ...(balance ? { balance_note: note.trim() } : {}) });
  };

  const descriptions: Record<PaymentActionName, string> = {
    APPROVE:
      request.status === "ADMIN_REVIEW" && !request.order.is_general
        ? "It moves on to Cost Control for their approval."
        : "It moves to payment pending. Pay it, then mark it paid here.",
    REJECT:
      request.status === "PAYMENT_PENDING"
        ? "Only do this if the money has not been sent. The requester is told why, and can correct it and send it again."
        : "The requester is told why, and can correct it and send it again.",
    RETURN: `${request.requester.name} is told what to correct, and sends it back to you.`,
    RESUBMIT: request.status === "REJECTED"
      ? "Correct the details and send it again. Review starts from the beginning."
      : "Correct the details and send it back to the same step.",
    CANCEL: "Withdraw this request. Nothing has been paid on it.",
    MARK_PAID: `Record the payment to ${payeeText(request)}.`,
    CLOSE: "Close the request once the payment and paperwork are settled.",
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn("max-h-[92dvh] overflow-y-auto", action === "RESUBMIT" ? "sm:max-w-xl" : "sm:max-w-md")}>
        <DialogHeader>
          <DialogTitle>
            {ACTION_LABELS[action]} · {request.order.order_no}
          </DialogTitle>
          <DialogDescription>{descriptions[action]}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {picksBank && (
            <div className="grid gap-1.5">
              <Label htmlFor="pr-act-bank">Pay from</Label>
              <BankSelect id="pr-act-bank" value={bank} onChange={setBank} paying={request.amount} />
            </div>
          )}
          {action === "RESUBMIT" && (
            <>
              {toCorrect && <p className="as-typed max-h-24 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-orange-400/60 bg-orange-500/10 px-3 py-2 text-sm">{toCorrect}</p>}
              <RequestFields draft={draft} onChange={setDraft} numberOptional={numberOptional} qr={qr} />
              {attachments && <AttachmentsPanel request={request} attachments={attachments} />}
            </>
          )}
          {restartsReview && (
            <div className="flex items-start gap-1.5 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              This asks for more or changes where it is paid, so review starts again from the
              beginning.
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="pr-note">
              {balance
                  ? `How the ${formatRupees(Math.abs(balance))} ${balance > 0 ? "left over" : "overspent"} was settled`
                : action === "RETURN"
                  ? "What to correct"
                : reasonRequired
                  ? "Reason"
                  : "Note (optional)"}
            </Label>
            <Textarea
              id="pr-note"
              rows={2}
              maxLength={500}
              autoFocus={action === "RETURN" || action === "REJECT"}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {held && <p className="text-sm text-orange-700 dark:text-orange-400">{held}</p>}
          {error && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Back
          </Button>
          <Button
            onClick={submit}
            disabled={run.isPending || !!held}
            variant={action === "REJECT" || action === "CANCEL" ? "destructive" : "default"}
          >
            {run.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {ACTION_LABELS[action]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
