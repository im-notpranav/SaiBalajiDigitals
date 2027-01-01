import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { apiErrorMessage } from "@/api/allocation";
import { fileUrl, formatRupees, payeeName, paymentAction, type PaymentRequest } from "@/api/payments";
import { BankSelect } from "./Banks";
import { CopyButton, MobileField, SEND_BACK, UPI_METHOD_LABELS, payeeText, readMobile } from "./PaymentBits";
import { QrPicture } from "./PayQr";

/**
 * Paying (owner, 2026-12-23): at the foot of the request as soon as it is approved, with the number
 * or QR to pay, an optional UTR and one button to finish.
 */
export function PayPanel({ request: r, onPaid, onReject, onReturn }: { request: PaymentRequest; onPaid: () => void; onReject?: () => void; onReturn?: () => void }) {
  const qc = useQueryClient();
  const [mobile, setMobile] = useState("");
  /** Given by name with neither a number nor a QR: the number paid is entered here. */
  const asksNumber = !r.upi_id && !r.qr;
  const [amount, setAmount] = useState(String(r.amount));
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [bank, setBank] = useState<number | null>(r.bank?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const paid = Number(amount);
  const short = Number.isFinite(paid) && paid > 0 && paid < r.amount - 0.005;
  const needsNote = short || !!r.fallback_reason_required;

  const run = useMutation({
    mutationFn: (data: Record<string, unknown>) => paymentAction(r.id, "MARK_PAID", data),
    onSuccess: (res) => {
      toast.success(`${formatRupees(paid)} paid to ${payeeName(r)}`, {
        description: res.request.status === "CLOSED" ? "The request is complete." : "It closes once the bill and expenses are in.",
      });
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      qc.invalidateQueries({ queryKey: ["banks"] });
      onPaid();
    },
    onError: (err) => {
      setError(apiErrorMessage(err, "Could not mark it paid"));
      // The QR may have been replaced while this was open: show the one saved now.
      if (r.qr) qc.invalidateQueries({ queryKey: ["payment-requests", "detail", r.id] });
    },
  });

  const submit = () => {
    setError(null);
    let to: Record<string, unknown> = r.qr ? { qr_id: r.qr.id } : {};
    if (asksNumber) {
      const read = readMobile(mobile);
      if ("error" in read) return setError(read.error);
      to = { ...read.value };
    }
    if (!Number.isFinite(paid) || paid <= 0) return setError("Enter the amount paid.");
    if (paid > r.amount) return setError(`Cannot pay more than the ${formatRupees(r.amount)} asked for.`);
    if (reference.trim() && reference.trim().length < 4) return setError("Enter the full UTR or bank reference, or leave it blank.");
    if (needsNote && !note.trim())
      return setError(short ? `Say why ${formatRupees(r.amount - paid)} less than asked is being paid.` : "Give a reason for covering Cost Control.");
    if (!bank) return setError("Pick the bank this is paid from.");
    run.mutate({ ...to, bank_id: bank, paid_amount: paid, payment_reference: reference.trim() || null, note: note.trim() || null });
  };

  return (
    <section className="flex flex-wrap gap-4 sm:flex-nowrap" aria-label="Pay">
      {r.qr && (
        <div className="grid shrink-0 justify-items-center gap-1 max-sm:w-full">
          <QrPicture src={fileUrl(r.qr.url)} name={payeeName(r)} className="h-32 w-32" />
          <span className="text-xs text-muted-foreground">Scan To Pay</span>
        </div>
      )}
      <div className="grid min-w-0 flex-1 content-between gap-2">
        <div className={cn("grid gap-3", asksNumber ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3")}>
          {asksNumber && <MobileField value={mobile} onChange={setMobile} />}
          <div className="grid content-start gap-1.5">
            <Label htmlFor="pay-amount">Amount Paid (₹)</Label>
            <Input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="pay-bank">Pay From</Label>
            <BankSelect id="pay-bank" value={bank} onChange={setBank} paying={Number.isFinite(paid) ? paid : 0} />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="pay-ref">
              UTR <span className="font-normal text-muted-foreground">(Optional)</span>
            </Label>
            <Input id="pay-ref" value={reference} maxLength={64} onChange={(e) => setReference(e.target.value)} />
          </div>
        </div>
        {needsNote && (
          <div className="grid items-center gap-1.5 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-3">
            <Label htmlFor="pay-note">{short ? `Why ${formatRupees(r.amount - paid)} less is paid` : "Reason for covering Cost Control"}</Label>
            <Input id="pay-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
            Pay {payeeName(r)}
            {r.upi_id && (
              <>
                <span className="as-typed break-all font-semibold tabular-nums">{payeeText(r)}</span>
                <CopyButton value={r.upi_id} what={UPI_METHOD_LABELS[r.upi_method]} />
              </>
            )}
          </p>
          <div data-dialog-footer="" className="ml-auto flex flex-wrap justify-end gap-2">
            {onReject && (
              <Button variant="outline" className="text-destructive hover:text-destructive" disabled={run.isPending} onClick={onReject}>
                Reject
              </Button>
            )}
            {onReturn && (
              <Button variant="outline" className={SEND_BACK} disabled={run.isPending} onClick={onReturn}>
                Send Back
              </Button>
            )}
            <Button onClick={submit} disabled={run.isPending}>
              {run.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden />}
              Mark As Paid
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
