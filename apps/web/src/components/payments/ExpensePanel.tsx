import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { formatRupees, paymentExpense, type PaymentRequest } from "@/api/payments";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * What was spent of a paid request (owner, 2026-12-22). The requester enters it, Cost Control
 * accepts it or sends it back, and the balance is settled when the request closes.
 */
export function ExpensePanel({ request: r }: { request: PaymentRequest }) {
  const e = r.expense;
  const qc = useQueryClient();
  const [amount, setAmount] = useState(e.amount == null ? "" : String(e.amount));
  const [note, setNote] = useState(e.note ?? "");
  const [why, setWhy] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: ({ step, data }: { step: "send" | "accept" | "return"; data: Record<string, unknown> }) => paymentExpense(r.id, step, data),
    onSuccess: (_res, { step }) => {
      toast.success(step === "send" ? "Expenses sent to Cost Control" : step === "accept" ? "Expenses accepted" : "Sent back");
      setWhy(null);
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
    },
    onError: (err) => toast.error("Not saved", { description: friendlyError(err) }),
  });
  if (e.amount == null && !e.can_send) return null;

  const send = (ev: FormEvent) => {
    ev.preventDefault();
    if (amount !== "") run.mutate({ step: "send", data: { amount: Number(amount), note: note.trim() || null } });
  };
  const paid = r.paid_amount ?? 0;

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="text-sm font-semibold">Expenses</h3>
      {e.amount != null && (
        <div className="grid grid-cols-3 gap-2 text-center text-sm">
          {(
            [
              ["Paid", paid, ""],
              ["Spent", e.amount, ""],
              ["Balance", e.balance ?? 0, (e.balance ?? 0) === 0 ? "text-success" : "text-orange-600 dark:text-orange-400"],
            ] as const
          ).map(([label, value, cls]) => (
            <div key={label}>
              <div className="text-xs text-muted-foreground">{label}</div>
              <div className={cn("font-semibold tabular-nums", cls)}>{formatRupees(value)}</div>
            </div>
          ))}
        </div>
      )}
      {e.accepted_at ? (
        <p className="text-xs text-success">Accepted by {e.accepted_by?.name ?? "Cost Control"}.{e.balance_note ? ` Balance: ${e.balance_note}` : ""}</p>
      ) : (
        e.amount != null && <p className="text-xs text-muted-foreground">{e.sent_at ? "Waiting for Cost Control to accept." : "Sent back: correct it and send again."}</p>
      )}
      {e.note && !e.can_send && <p className="text-sm text-muted-foreground">{e.note}</p>}

      {e.can_send && (
        <form onSubmit={send} className="grid gap-2 sm:grid-cols-[8rem_1fr_auto]">
          <Input type="number" inputMode="decimal" min="0" step="0.01" required value={amount} onChange={(ev) => setAmount(ev.target.value)} placeholder="Spent (₹)" aria-label="Amount spent (₹)" />
          <Input value={note} maxLength={500} onChange={(ev) => setNote(ev.target.value)} placeholder="Note (optional)" aria-label="Note" />
          <Button type="submit" disabled={run.isPending}>Send</Button>
        </form>
      )}
      {e.can_check && (
        <div className="flex flex-wrap justify-end gap-2">
          {why !== null && <Input value={why} maxLength={500} onChange={(ev) => setWhy(ev.target.value)} placeholder="What needs to change?" aria-label="What needs to change?" autoFocus className="min-w-48 flex-1" />}
          <Button variant="outline" disabled={run.isPending || (why !== null && why.trim().length < 3)} onClick={() => (why === null ? setWhy("") : run.mutate({ step: "return", data: { note: why.trim() } }))}>
            Send back
          </Button>
          <Button disabled={run.isPending} onClick={() => run.mutate({ step: "accept", data: {} })}>Accept expenses</Button>
        </div>
      )}
    </section>
  );
}
