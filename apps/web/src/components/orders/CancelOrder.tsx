import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleSlash2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createChangeRequest, fetchOrderChangeRequests } from "@/api/changeRequests";
import { cancelOrder } from "@/api/orders";
import { friendlyError } from "@/lib/friendly-error";

interface OpenOrder {
  id: number;
  order_no: string;
  status: string;
  /** Why it cannot be cancelled, in the server's words. Null when it can; missing for those who may not. */
  cancel_problem?: string | null;
}

/**
 * Cancels an order that has no bill and no money from the client (owner, 2027-01-01). An
 * Admin does it at once, and the order's CSM asks for it. Both write why. When it cannot be
 * cancelled the reason stands here in place of the button.
 */
export function CancelOrderPanel({ order, ask = false }: { order: OpenOrder; /** The CSM's panel: sends a request. */ ask?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const shown = order.status !== "Completed" && order.cancel_problem !== undefined && (order.status !== "PaymentReceived" || !order.cancel_problem);
  const { data } = useQuery({
    queryKey: ["change-requests", order.id],
    queryFn: () => fetchOrderChangeRequests(order.id),
    enabled: shown,
  });
  const asked = data?.requests.find((r) => r.kind === "CANCEL_ORDER" && r.status === "PENDING");
  const send = useMutation({
    mutationFn: async () => {
      if (ask) await createChangeRequest(order.id, { kind: "CANCEL_ORDER", reason: reason.trim() });
      else await cancelOrder(order.id, reason.trim());
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["order"] });
      qc.invalidateQueries({ queryKey: ["orders"] });
      qc.invalidateQueries({ queryKey: ["change-requests"] });
      toast.success(ask ? "Sent to the admin" : `${order.order_no} is cancelled`, {
        description: ask ? "You are told as soon as it is decided." : undefined,
      });
      setOpen(false);
      setReason("");
    },
    onError: (e) => toast.error(ask ? "Not sent" : "Not cancelled", { description: friendlyError(e) }),
  });
  if (!shown) return null;
  const title = ask ? "Ask To Cancel" : "Cancel Order";
  const ready = reason.trim().length >= 3;

  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <CircleSlash2 className="h-4 w-4 text-muted-foreground" aria-hidden /> Cancel Order
      </h3>
      {order.cancel_problem ? (
        <p className="text-sm text-muted-foreground">{order.cancel_problem}</p>
      ) : ask && asked ? (
        <p className="text-sm font-medium text-orange-700 dark:text-orange-400" role="status">
          Asked to cancel. Waiting for the admin.
        </p>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted-foreground">
            {asked
              ? `${asked.requester?.name ?? "The CSM"} has asked for this: ${asked.reason}`
              : "For an order the client does not want any more. Work on it stops, and its amount is not counted anywhere."}
          </p>
          <Button variant="outline" onClick={() => setOpen(true)}>
            {title}
          </Button>
        </>
      )}
      <Dialog open={open} onOpenChange={(o) => !send.isPending && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {title} · {order.order_no}
            </DialogTitle>
            <DialogDescription>
              {ask
                ? "The admin decides. Your reason goes with the request."
                : "Unfinished printing and field jobs stop now, and the people on them are told. The Admin can reopen the order later."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!ready) return void toast.error("Write the reason.");
              send.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="cancel-order-reason">Reason *</Label>
              <Textarea
                id="cancel-order-reason"
                rows={3}
                maxLength={500}
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. The client dropped the campaign"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={send.isPending}>
                Back
              </Button>
              <Button type="submit" variant={ask ? "default" : "destructive"} disabled={send.isPending || !ready}>
                {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                {ask ? "Send Request" : "Cancel Order"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
