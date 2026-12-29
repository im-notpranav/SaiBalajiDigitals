import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { fetchOrder, forceCloseOrder } from "@/api/orders";
import { CloseRemarkFields, EMPTY_CLOSE_REMARK, closeRemarkReady, type CloseRemark } from "@/components/orders/CloseRemarkFields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";

/**
 * Force close, the Super Admin's alone (owner, 2026-12-29), in three steps: the remark and the
 * money written off, a tick that it is understood, and the order number typed.
 */
export function ForceCloseDialog({ order, onClose }: { order: { id: number; order_no: string } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState(1);
  const [remark, setRemark] = useState<CloseRemark>(EMPTY_CLOSE_REMARK);
  const [understood, setUnderstood] = useState(false);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    setStep(1);
    setRemark(EMPTY_CLOSE_REMARK);
    setUnderstood(false);
    setTyped("");
  }, [order?.id]);

  const id = order?.id ?? 0;
  const { data, isLoading, error } = useQuery({ queryKey: ["order", String(id)], queryFn: () => fetchOrder(id), enabled: !!order });
  const billing = (data?.order as { billing?: { value: number; received: number; short: number } } | undefined)?.billing;

  const close = useMutation({
    mutationFn: () => forceCloseOrder(id, { remarks: remark.remarks, remarks_other_text: remark.text.trim(), confirm_order_no: typed.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["order"] });
      qc.invalidateQueries({ queryKey: ["orders"] });
      toast.success(`Order ${order?.order_no} force closed`);
      onClose();
    },
    onError: (e) => toast.error("Not closed", { description: friendlyError(e) }),
  });

  if (!order) return null;
  const matches = typed.trim().toLowerCase() === order.order_no.trim().toLowerCase();
  const ready = step === 1 ? closeRemarkReady(remark) && !!billing : step === 2 ? understood : matches;
  return (
    <Dialog open onOpenChange={(o) => !o && !close.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Force close {order.order_no}</DialogTitle>
          <DialogDescription>Step {step} of 3. This skips every other check on the order.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready || close.isPending) return;
            if (step < 3) setStep(step + 1);
            else close.mutate();
          }}
        >
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" />
            ) : error || !billing ? (
              <p className="text-destructive">The money on this order could not be read. Close this and try again.</p>
            ) : (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
                <dt className="text-muted-foreground">Order value</dt>
                <dd className="text-right">{inr(billing.value)}</dd>
                <dt className="text-muted-foreground">Received</dt>
                <dd className="text-right">{inr(billing.received)}</dd>
                <dt className="font-semibold text-destructive">Written off</dt>
                <dd className="text-right font-semibold text-destructive">{inr(billing.short)}</dd>
              </dl>
            )}
          </div>
          {step === 1 && <CloseRemarkFields value={remark} onChange={setRemark} idPrefix="force-close" />}
          {step === 2 && (
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
              <Checkbox className="mt-0.5" autoFocus checked={understood} onCheckedChange={(v) => setUnderstood(v === true)} />
              <span>I understand that the order closes now, unfinished work on it stops, and {inr(billing?.short ?? 0)} is written off.</span>
            </label>
          )}
          {step === 3 && (
            <div className="grid gap-1.5">
              <Label htmlFor="force-close-no">Type {order.order_no} to confirm</Label>
              <Input id="force-close-no" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={close.isPending} onClick={() => (step === 1 ? onClose() : setStep(step - 1))}>
              {step === 1 ? "Cancel" : "Back"}
            </Button>
            <Button type="submit" variant={step === 3 ? "destructive" : "default"} disabled={!ready || close.isPending}>
              {close.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {step === 3 ? "Force close order" : "Next"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
