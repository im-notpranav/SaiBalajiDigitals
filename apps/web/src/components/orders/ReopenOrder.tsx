import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, LockOpen } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createChangeRequest, fetchOrderChangeRequests } from "@/api/changeRequests";
import { reopenOrder } from "@/api/orders";
import { friendlyError } from "@/lib/friendly-error";

type ClosedOrder = { id: number; order_no: string; status: string; merged_into_no?: string | null };

/**
 * A closed order is reopened by the admin only; its CSM asks for it (owner, 2026-12-23). Both
 * write why. Fully paid and merged orders stay closed.
 */
export function ReopenOrderButton({ order, ask = false }: { order: ClosedOrder; /** The CSM's button: sends a request. */ ask?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const closed = order.status === "Completed" && !order.merged_into_no;
  const { data } = useQuery({
    queryKey: ["change-requests", order.id],
    queryFn: () => fetchOrderChangeRequests(order.id),
    enabled: closed && ask,
  });
  const waiting = ask && !!data?.requests.some((r) => r.kind === "REOPEN" && r.status === "PENDING");
  const send = useMutation({
    mutationFn: async () => {
      if (ask) await createChangeRequest(order.id, { kind: "REOPEN", reason: reason.trim() });
      else await reopenOrder(order.id, reason.trim());
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["order"] });
      qc.invalidateQueries({ queryKey: ["orders"] });
      qc.invalidateQueries({ queryKey: ["change-requests"] });
      toast.success(ask ? "Sent to the admin" : `${order.order_no} is open again`, {
        description: ask ? "You are told as soon as it is decided." : undefined,
      });
      setOpen(false);
      setReason("");
    },
    onError: (e) => toast.error(ask ? "Not sent" : "Not reopened", { description: friendlyError(e) }),
  });
  if (!closed) return null;
  const title = ask ? "Request reopening" : "Reopen order";

  return (
    <>
      <Button variant={ask ? "default" : "outline"} className="gap-2" disabled={waiting} onClick={() => setOpen(true)}>
        <LockOpen className="h-4 w-4" aria-hidden /> {waiting ? "Reopening requested" : title}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !send.isPending && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {title} · {order.order_no}
            </DialogTitle>
            <DialogDescription>
              {ask
                ? "Only the admin can reopen a closed order. Your reason goes with the request."
                : "It goes back to where its work, bills and payments stand. The order's CSM is told."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim().length < 3) return void toast.error("Write the reason.");
              send.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="reopen-reason">Reason *</Label>
              <Textarea id="reopen-reason" rows={3} maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The client wants one more board" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={send.isPending}>
                Back
              </Button>
              <Button type="submit" disabled={send.isPending || reason.trim().length < 3}>
                {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                {ask ? "Send request" : "Reopen"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
