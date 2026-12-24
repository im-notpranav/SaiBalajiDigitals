import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { formatRupees, formatWhen, payeeName, recordMoney, type PaymentRequest } from "@/api/payments";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { BankSelect } from "./Banks";

/**
 * Money that came back on a paid request, or was added to it (owner, 2026-12-24). Cost Control
 * records both; what is left is what the request cost its order.
 */
export function MoneyMoves({ request: r }: { request: PaymentRequest }) {
  const [step, setStep] = useState<"extra" | "returned" | null>(null);
  const m = r.money;
  if (!m.can_record && m.moves.length === 0) return null;
  const figures: [string, string, string][] = [
    ["Paid first", formatRupees(m.first_paid), ""],
    ...(m.extra ? [["Added", `+${formatRupees(m.extra)}`, ""] as [string, string, string]] : []),
    ...(m.returned ? [["Returned", `−${formatRupees(m.returned)}`, ""] as [string, string, string]] : []),
    ["Order expense", formatRupees(r.paid_amount), "text-blue-600 dark:text-blue-400"],
  ];

  return (
    <section className="space-y-3 rounded-xl border p-4" aria-label="Returned and extra money">
      {m.moves.length > 0 && (
        <>
          <div className="flex flex-wrap justify-around gap-3 text-center text-sm">
            {figures.map(([label, value, cls]) => (
              <div key={label}>
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className={cn("font-semibold tabular-nums", cls)}>{value}</div>
              </div>
            ))}
          </div>
          <ul className="space-y-1 text-xs text-muted-foreground">
            {m.moves.map((x) => (
              <li key={x.id}>
                <span className="font-medium text-foreground">{formatRupees(x.amount)} {x.kind === "EXTRA" ? "added" : "returned"}</span>
                {x.bank && ` ${x.kind === "EXTRA" ? "from" : "into"} ${x.bank.short_name}`} · {x.by?.name ?? "—"} · {formatWhen(x.created_at)}
                {x.reference && ` · ref ${x.reference}`}
                {x.note && ` · ${x.note}`}
              </li>
            ))}
          </ul>
        </>
      )}
      {m.can_record && step === null && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!r.paid_amount} onClick={() => setStep("returned")}>Record returned money</Button>
          <Button size="sm" variant="outline" onClick={() => setStep("extra")}>Pay more on this request</Button>
        </div>
      )}
      {step && <MoneyForm key={step} request={r} kind={step} onDone={() => setStep(null)} />}
    </section>
  );
}

function MoneyForm({ request: r, kind, onDone }: { request: PaymentRequest; kind: "extra" | "returned"; onDone: () => void }) {
  const extra = kind === "extra";
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [bank, setBank] = useState<number | null>(r.bank?.id ?? null);
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  // One key for this form, so a second click or a retry is recorded once.
  const [key] = useState(() => crypto.randomUUID());
  const value = Number(amount);
  const ok = Number.isFinite(value) && value > 0;
  const paid = r.paid_amount ?? 0;
  const noteNeeded = extra || !!r.fallback_reason_required;
  const run = useMutation({
    mutationFn: () => recordMoney(r.id, kind, { amount: value, bank_id: bank!, note: note.trim() || null, payment_reference: reference.trim() || null, idempotency_key: key }),
    onSuccess: (res) => {
      toast.success(extra ? `${formatRupees(value)} more paid to ${payeeName(r)}` : `${formatRupees(value)} returned`, {
        description: `Order expense is now ${formatRupees(res.request.paid_amount)}.`,
      });
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      qc.invalidateQueries({ queryKey: ["banks"] });
      onDone();
    },
    onError: (err) => setError(friendlyError(err)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (run.isPending) return;
    if (!ok) return setError("Enter the amount.");
    if (!extra && value > paid) return setError(`No more than the ${formatRupees(paid)} paid can come back.`);
    if (!bank) return setError(extra ? "Pick the bank this is paid from." : "Pick the bank it came into.");
    if (noteNeeded && !note.trim()) return setError("Give a reason.");
    if (reference.trim() && reference.trim().length < 4) return setError("Enter the full UTR or bank reference, or leave it blank.");
    setError(null);
    run.mutate();
  };

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg bg-blue-500/5 p-3">
      <h4 className="text-sm font-semibold">{extra ? `Pay ${payeeName(r)} more` : `Money returned by ${payeeName(r)}`}</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <Label htmlFor="move-amount">{extra ? "Extra amount (₹)" : "Amount returned (₹)"}</Label>
          <Input id="move-amount" inputMode="decimal" autoFocus autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
          {ok && (extra || value <= paid) && <p className="text-xs text-muted-foreground">Order expense becomes {formatRupees(paid + (extra ? value : -value))}.</p>}
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="move-bank">{extra ? "Pay from" : "Came into"}</Label>
          <BankSelect id="move-bank" value={bank} onChange={setBank} paying={extra ? (ok ? value : 0) : undefined} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="move-note">Reason {!noteNeeded && <span className="font-normal text-muted-foreground">(Optional)</span>}</Label>
          <Input id="move-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="move-ref">UTR <span className="font-normal text-muted-foreground">(Optional)</span></Label>
          <Input id="move-ref" maxLength={64} value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" size="sm" disabled={run.isPending}>
          {run.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
          {extra ? "Record payment" : "Record return"}
        </Button>
      </div>
    </form>
  );
}
