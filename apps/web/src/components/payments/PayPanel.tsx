import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { apiErrorMessage } from "@/api/allocation";
import { approveAndPay, fileUrl, formatRupees, payeeName, paymentAction, type PayQr, type PaymentRequest } from "@/api/payments";
import { BankSelect } from "./Banks";
import { CopyButton, MobileField, SEND_BACK, UPI_METHOD_LABELS, payeeText, readMobile } from "./PaymentBits";
import { QrPicture, qrWhen } from "./PayQr";

/**
 * Who is paid, how much and on what, with the QR large enough to scan off the screen and nothing to
 * press first (owner, 2027-01-02). `onPick` is there when the person has both a QR and a number.
 */
export function PayTarget({ request: r, qr, onPick }: { request: PaymentRequest; qr: PayQr | null; onPick?: (on: "QR" | "NUMBER") => void }) {
  return (
    <section className="grid content-start justify-items-center gap-2" aria-label="Pay to">
      <p className="text-center md:hidden">
        <span className="block font-semibold">{payeeName(r)}</span>
        <span className="block text-2xl font-bold tabular-nums">{formatRupees(r.amount)}</span>
        <span className="block font-mono text-xs text-muted-foreground">{r.order.order_no}</span>
      </p>
      {onPick && (
        <div role="radiogroup" aria-label="Pay on" className="grid w-60 grid-cols-2 gap-1.5">
          {([["QR", "QR"], ["NUMBER", "UPI Number"]] as const).map(([on, label]) => (
            <button
              key={on}
              type="button"
              role="radio"
              aria-checked={(on === "QR") === !!qr}
              onClick={() => onPick(on)}
              className={cn("min-h-9 rounded-lg border px-2 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", (on === "QR") === !!qr ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted/60")}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {qr ? (
        <>
          <QrPicture src={fileUrl(qr.url)} name={payeeName(r)} className="h-60 w-60 p-1" />
          <span className="text-center text-xs text-muted-foreground">{qrWhen(qr)}</span>
        </>
      ) : (
        <p className="flex items-center gap-1.5 rounded-xl border bg-blue-500/5 px-4 py-3 text-lg font-bold tabular-nums">
          <span className="as-typed break-all">{payeeText(r)}</span>
          {r.upi_id && <CopyButton value={r.upi_id} what={UPI_METHOD_LABELS[r.upi_method]} />}
        </p>
      )}
    </section>
  );
}

/**
 * Paying (owner, 2026-12-23): at the foot of the request, with an optional UTR and one button to
 * finish. `approving`: it waits for Cost Control, who approve and pay it in one step, or only approve
 * it (owner, 2027-01-02). `qr` is the one they scan, or null when the number is paid.
 */
export function PayPanel({ request: r, qr, approving, onDone, onReject, onReturn }: { request: PaymentRequest; qr: PayQr | null; approving: boolean; onDone: () => void; onReject?: () => void; onReturn?: () => void }) {
  const qc = useQueryClient();
  const [mobile, setMobile] = useState("");
  /** Given by name with neither a number nor a QR: the number paid is entered here. */
  const asksNumber = !r.upi_id && !qr;
  const [amount, setAmount] = useState(String(r.amount));
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [bank, setBank] = useState<number | null>(r.bank?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const paid = Number(amount);
  const short = Number.isFinite(paid) && paid > 0 && paid < r.amount - 0.005;
  const needsNote = short || !!r.fallback_reason_required;

  const run = useMutation({
    mutationFn: (data: Record<string, unknown>) => (approving ? approveAndPay(r.id, data) : paymentAction(r.id, "MARK_PAID", data)),
    onSuccess: (res) => {
      toast.success(`${formatRupees(paid)} paid to ${payeeName(r)}`, {
        description: res.request.status === "CLOSED" ? "The request is complete." : "It closes once the bill and expenses are in.",
      });
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      qc.invalidateQueries({ queryKey: ["banks"] });
      onDone();
    },
    onError: (err) => {
      setError(apiErrorMessage(err, "Could not mark it paid"));
      // The QR may have been replaced while this was open: show the one saved now.
      if (qr) qc.invalidateQueries({ queryKey: ["payment-requests", "detail", r.id] });
    },
  });

  const approve = useMutation({
    mutationFn: () => paymentAction(r.id, "APPROVE", { bank_id: bank, note: note.trim() || null }),
    onSuccess: () => {
      toast.success(`Approved: ${formatRupees(r.amount)} for ${payeeName(r)}`, { description: "It waits in To Pay." });
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      onDone();
    },
    onError: (err) => setError(apiErrorMessage(err, "Could not approve it")),
  });
  const busy = run.isPending || approve.isPending;

  const approveOnly = () => {
    setError(null);
    if (!bank) return setError("Pick the bank this is paid from.");
    if (r.fallback_reason_required && !note.trim()) return setError("Give a reason for covering Cost Control.");
    approve.mutate();
  };

  const submit = () => {
    setError(null);
    let to: Record<string, unknown> = qr ? { qr_id: qr.id } : {};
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
    <section className="grid gap-2" aria-label="Pay">
      <div className={cn("grid grid-cols-2 gap-3", asksNumber ? "sm:grid-cols-4" : "sm:grid-cols-3")}>
        {asksNumber && <div className="max-sm:col-span-2"><MobileField value={mobile} onChange={setMobile} /></div>}
        <div className="grid content-start gap-1.5">
          <Label htmlFor="pay-amount">Amount Paid (₹)</Label>
          <Input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
        </div>
        <div className="grid content-start gap-1.5 max-sm:order-first max-sm:col-span-2">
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
      <div data-dialog-footer="" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
        {onReject && (
          <Button variant="outline" className="text-destructive hover:text-destructive" disabled={busy} onClick={onReject}>
            Reject
          </Button>
        )}
        {onReturn && (
          <Button variant="outline" className={SEND_BACK} disabled={busy} onClick={onReturn}>
            Send Back
          </Button>
        )}
        {approving && (
          <Button variant="outline" className="border-primary/60 text-primary hover:text-primary" disabled={busy} onClick={approveOnly}>
            {approve.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            Approve Only
          </Button>
        )}
        <Button className={cn(!approving && "max-sm:col-span-2")} onClick={submit} disabled={busy}>
          {run.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden />}
          {approving ? "Approve And Pay" : "Mark As Paid"}
        </Button>
      </div>
    </section>
  );
}
