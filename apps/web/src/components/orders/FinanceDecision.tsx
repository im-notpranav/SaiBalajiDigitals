import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiClient } from "@/api/client";
import { friendlyError } from "@/lib/friendly-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Bill = { id: number; invoice_no: string; amount_received?: number | string | null };
type Props = { order: { id: number; advance_limit?: number; invoices?: Bill[] }; cash?: boolean };

export function FinanceDecision({ order, cash }: Props) {
  const client = useQueryClient();
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [receipt, setReceipt] = useState("");
  const collections = (order.invoices ?? []).filter(i => Number(i.amount_received) > 0);
  const selected = collections.find(i => String(i.id) === receipt);
  const save = useMutation({
    mutationFn: async () => {
      if (selected) {
        await apiClient.patch(`/orders/${order.id}/invoices/${selected.id}/payment-edit`, {
          amount_received: Number(amount), correction_reason: reason,
        });
      } else {
        await apiClient.post(`/billing/${order.id}/${cash ? "cash-review" : "advance"}`, {
          reason, ...(cash ? {} : { limit: Number(amount) }),
        });
      }
    },
    onSuccess: () => {
      setReason("");
      setAmount("");
      setReceipt("");
      void client.invalidateQueries();
      toast.success("Decision recorded");
    },
    onError: err => toast.error(friendlyError(err)),
  });
  return (
    <details className="surface-panel mb-4 p-4" open={cash}>
      <summary className="cursor-pointer font-semibold">
        {cash ? "Reconcile existing cash invoices" : "Advance billing and collection corrections"}
      </summary>
      <form className="mt-3 grid gap-3" onSubmit={e => { e.preventDefault(); if (reason.trim() && !save.isPending) save.mutate(); }}>
        {cash ? <p>Check previous invoices and receipts below. Confirm the remaining balance before raising another bill.</p> : <>
          <label>Decision
            <select className="mt-1 block w-full rounded border bg-background p-2" value={receipt}
              onChange={e => { setReceipt(e.target.value); setAmount(""); setReason(""); }}>
              <option value="">Set advance limit (currently ₹{order.advance_limit ?? 0})</option>
              {collections.map(i => <option key={i.id} value={i.id}>Correct {i.invoice_no} · ₹{i.amount_received} received</option>)}
            </select>
          </label>
          <p className="text-sm text-muted-foreground">{selected ?
            "Record a completed refund, credit or approved correction. This does not transfer funds." :
            "Set the maximum outstanding advance above installed work. Total bills cannot exceed the order value. A different employee issues the advance invoice."}</p>
          <label>{selected ? "Revised amount received (₹)" : "Approved advance limit (₹)"}
            <Input required type="number" min={0} max={selected ? Number(selected.amount_received) - 0.01 : undefined} step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
          </label>
        </>}
        <label>{selected ? "Reason and refund, credit or correction reference" : cash ? "Reconciliation note" : "Reason for approval or change"}
          <Input required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
        </label>
        <Button className="justify-self-start" disabled={!reason.trim() || save.isPending}>
          {cash ? "Confirm reconciliation" : selected ? "Approve corrected collection" : "Approve limit"}
        </Button>
      </form>
    </details>
  );
}
