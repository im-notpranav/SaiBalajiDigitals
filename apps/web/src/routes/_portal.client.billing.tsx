import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, ReceiptText, Send } from "lucide-react";
import { toast } from "sonner";
import { askForBill, fetchClientBilling, type ClientBillingOrder } from "@/api/clientPortal";
import { day, plural } from "@/components/client-portal/ClientOrders";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/friendly-error";

export const Route = createFileRoute("/_portal/client/billing")({
  head: () => ({ meta: [{ title: "Billing — SBD CRM" }] }),
  component: ClientBillingPage,
});

const STATE = {
  ready: { label: "Not requested", cls: "bg-orange-500/15 text-orange-700 dark:text-orange-400" },
  asked: { label: "Requested", cls: "bg-blue-500/15 text-blue-700 dark:text-blue-400" },
  preparing: { label: "Bill being prepared", cls: "bg-blue-500/15 text-blue-700 dark:text-blue-400" },
} as const;

/** Orders with installed work not billed yet; the client asks the CSM for the bill from here. */
function ClientBillingPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["client-portal", "billing"], queryFn: fetchClientBilling });
  const [asking, setAsking] = useState<ClientBillingOrder | null>(null);
  return (
    <>
      <PageHeader title="Billing" description="Orders with installed work waiting for their bill. Bills already made are under Payments." />
      {isLoading ? (
        <LoadingState label="Loading…" />
      ) : !data ? (
        <ErrorState title="Couldn't load your orders in billing" error={error} onRetry={() => refetch()} />
      ) : data.orders.length === 0 ? (
        <EmptyState icon={ReceiptText} title="Nothing in billing" description="An order shows here once work on it is installed." />
      ) : (
        <ul className="surface-panel divide-y">
          {data.orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to="/client/orders" search={{ open: o.id }} className="font-semibold text-primary hover:underline">
                    {o.order_no}
                  </Link>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATE[o.state].cls}`}>{STATE[o.state].label}</span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {[
                    day(o.date),
                    o.po_number ? `PO ${o.po_number}` : "",
                    plural(o.store_count, "store"),
                    `${o.lines_installed} of ${plural(o.line_count, "line")} installed`,
                    o.asked_at ? `you asked on ${day(o.asked_at)}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              {o.can_ask && (
                <Button size="sm" variant={o.state === "asked" ? "outline" : "default"} onClick={() => setAsking(o)}>
                  <Send aria-hidden /> {o.state === "asked" ? "Remind" : "Request Bill"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {asking && <AskDialog order={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

function AskDialog({ order, onClose }: { order: ClientBillingOrder; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const ask = useMutation({
    mutationFn: () => askForBill(order.id, note.trim() || null),
    onSuccess: () => {
      toast.success(`Bill requested for ${order.order_no}`, { description: "Your service manager has been told." });
      void qc.invalidateQueries({ queryKey: ["client-portal"] });
      onClose();
    },
    onError: (e) => toast.error("Not requested", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !ask.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Request the bill of {order.order_no}</DialogTitle>
          <DialogDescription>We will make the bill for the work installed so far. It shows under Payments once made.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="ask-note">
            Note <span className="font-normal text-muted-foreground">(Optional)</span>
          </Label>
          <Textarea id="ask-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
        </div>
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={ask.isPending}>
            Cancel
          </Button>
          <Button onClick={() => ask.mutate()} disabled={ask.isPending}>
            {ask.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} Request Bill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
