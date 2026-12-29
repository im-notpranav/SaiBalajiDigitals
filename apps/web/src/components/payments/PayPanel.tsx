import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiErrorMessage } from "@/api/allocation";
import { formatRupees, payeeName, paymentAction, type PaymentRequest } from "@/api/payments";
import { BankSelect } from "./Banks";
import { PayToField, UPI_METHOD_LABELS, payeeText, readPayTo } from "./PaymentBits";

/**
 * The payment screen (owner, 2026-12-23): shown on the request as soon as it is approved, with the
 * number to pay, an optional UTR and one button to finish.
 */
export function PayPanel({ request: r, onPaid, onReject }: { request: PaymentRequest; onPaid: () => void; onReject?: () => void }) {
  const qc = useQueryClient();
  const [payTo, setPayTo] = useState({ upi_method: "MOBILE" as PaymentRequest["upi_method"], upi_id: "", upi_mobile: "" });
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
    onError: (err) => setError(apiErrorMessage(err, "Could not mark it paid")),
  });

  const submit = () => {
    setError(null);
    let to = {};
    if (!r.upi_id) {
      const read = readPayTo(payTo);
      if ("error" in read) return setError(read.error);
      to = read.value;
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
    <section className="grid gap-3 rounded-xl border-2 border-primary/40 bg-primary/5 p-3 sm:p-4" aria-label="Pay">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">Pay {payeeName(r)}</div>
          {r.upi_id && <div className="as-typed break-all font-mono text-xl font-bold tabular-nums">{payeeText(r)}</div>}
        </div>
        {r.upi_id && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(r.upi_id!);
              toast.success(`${UPI_METHOD_LABELS[r.upi_method]} copied`);
            }}
          >
            <Copy className="mr-1.5 h-4 w-4" aria-hidden /> Copy
          </Button>
        )}
      </div>
      {!r.upi_id && <PayToField draft={payTo} onChange={(p) => setPayTo((d) => ({ ...d, ...p }))} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="pay-amount">Amount Paid (₹)</Label>
          <Input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pay-ref">
            UTR <span className="font-normal text-muted-foreground">(Optional)</span>
          </Label>
          <Input id="pay-ref" value={reference} maxLength={64} onChange={(e) => setReference(e.target.value)} />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="pay-bank">Pay From</Label>
        <BankSelect id="pay-bank" value={bank} onChange={setBank} paying={Number.isFinite(paid) ? paid : 0} />
      </div>
      {needsNote && (
        <div className="grid gap-1.5">
          <Label htmlFor="pay-note">{short ? `Why ${formatRupees(r.amount - paid)} less is paid` : "Reason for covering Cost Control"}</Label>
          <Input id="pay-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {onReject && (
          <Button variant="outline" className="text-destructive hover:text-destructive" disabled={run.isPending} onClick={onReject}>
            Reject
          </Button>
        )}
        <Button onClick={submit} disabled={run.isPending}>
          {run.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden />}
          Mark As Paid
        </Button>
      </div>
    </section>
  );
}
