import { isOverseer, useAuth } from "@/lib/auth-store";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Ban, CheckCircle2, Loader2, Scale, X } from "lucide-react";
import { AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { sendBackOrderAsk } from "@/api/changeRequests";
import { OrderPaymentClaims } from "@/components/billing/PaymentClaims";
import { OrderCreditNotes } from "@/components/billing/CreditNotes";
import { OfOrder } from "@/components/orders/OfOrder";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  approveCloseRequest,
  rejectCloseRequest,
  requestCloseShort,
  setOrderValue,
  type BillingFigures,
  type CloseRequest,
} from "@/api/billing";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";

/**
 * Where the order's bills stand against its value, and the three ways an order that will not
 * be paid in full gets closed (role review D13/D14, 2026-12-11):
 *  - Accounts asks to close it short; the admin approves or rejects;
 *  - the admin sets a new order value;
 *  - the admin force-closes it (on the admin order page), writing off what is not received.
 * Shown to Accounts and the admin only. Above it, the client payments the CSM enters for Accounts
 * to approve (owner, 2026-12-29), which the order's CSM sees too.
 */
export function OrderBillingPanel({ order, userRole }: { order: any; userRole?: string }) {
  const office = userRole === "ADMIN" || userRole === "ACCOUNTS" || isOverseer(userRole);
  if (!order.billing || !(office || userRole === "CSM")) return null;
  return (
    <>
      <OrderPaymentClaims orderId={order.id} orderNo={order.order_no} />
      <OrderCreditNotes orderId={order.id} />
      {/* Nothing is billed or owed on a cancelled order. */}
      {office && !order.cancelled_at && <BillingFiguresPanel order={order} userRole={userRole} />}
    </>
  );
}

function BillingFiguresPanel({ order, userRole }: { order: any; userRole?: string }) {
  const queryClient = useQueryClient();
  const viewer = useAuth().user;
  const billing: BillingFigures | undefined = order.billing;
  const requests: CloseRequest[] = order.closeRequests ?? [];
  const [asking, setAsking] = useState(false);
  const [settingValue, setSettingValue] = useState(false);
  const [deciding, setDeciding] = useState<CloseShortMode | null>(null);

  if (!billing) return null;
  const isAdmin = userRole === "ADMIN";
  const closed = order.status === "Completed" || order.status === "PaymentReceived";
  const waiting = requests.find((r) => r.status === "Requested");
  const hasBills = (order.invoices ?? []).length > 0;
  const canAsk = !closed && hasBills && billing.short >= 0.005 && !waiting;
  const writeOff = Number(order.write_off_amount ?? 0);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["order", String(order.id)] });
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["accountant-dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["close-requests"] });
  };

  return (
    <section className="surface-panel p-3 sm:p-4" aria-labelledby={`billing-${order.id}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 id={`billing-${order.id}`} className="text-sm font-semibold">
          Billing against the order value<OfOrder orderNo={order.order_no} client={order.client_name} person={order.cash_name} />
        </h2>
        <div className="flex flex-wrap gap-2">
          {canAsk && (
            <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
              <Ban className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Ask to close short
            </Button>
          )}
          {isAdmin && !closed && (order.stores ?? []).length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setSettingValue(true)}>
              <Scale className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Set order value
            </Button>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-6">
        <Figure label="Order value" value={inr(billing.value)} />
        <Figure label="Billed" value={inr(billing.billed)} />
        <Figure label="Tax on bills" value={inr(billing.tax)} />
        <Figure
          label="Left to bill"
          value={inr(billing.left_to_bill)}
          tone={!closed && billing.left_to_bill >= 0.005 && hasBills ? "warn" : undefined}
        />
        <Figure label="Received" value={inr(billing.received)} />
        {closed && order.closed_at ? (
          <Figure label="Written off" value={inr(writeOff)} tone={writeOff > 0 ? "warn" : undefined} />
        ) : (
          <Figure label="Not yet received" value={inr(billing.short)} />
        )}
      </dl>

      {!closed && billing.over_billed >= 0.005 && (
        <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          The bills are {inr(billing.over_billed)} above the order value. Edit a bill down to match.
        </p>
      )}

      {closed && order.closed_at && (
        <p className="mt-3 text-xs text-muted-foreground">
          Closed by {order.closer?.name ?? "the admin"} on {format(new Date(order.closed_at), "dd MMM yyyy")}
          {writeOff > 0 ? `, with ${inr(writeOff)} written off.` : ", paid in full."}
        </p>
      )}

      {waiting && (
        <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          <p className="font-medium">
            {waiting.requester?.name ?? "Accounts"} asks to close this order with {inr(waiting.short_amount)} not received
          </p>
          <p className="mt-1 text-muted-foreground">“{waiting.reason}”</p>
          <p className="mt-1 text-xs text-muted-foreground">Asked {format(new Date(waiting.created_at), "dd MMM yyyy, h:mm a")}</p>
          {isAdmin && waiting.requested_by !== viewer?.id ? (
            <div data-actions="" className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setDeciding("approve")}>
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Approve and close
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDeciding("reject")}>
                <X className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Reject
              </Button>
              <SendBackButton size="sm" onClick={() => setDeciding("back")} />
            </div>
          ) : (
            <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-400">Waiting for the admin.</p>
          )}
        </div>
      )}

      {requests.filter((r) => r.status !== "Requested").length > 0 && (
        <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
          {requests
            .filter((r) => r.status !== "Requested")
            .map((r) => (
              <li key={r.id}>
                Close short {r.status === "Approved" ? "approved" : "rejected"} by {r.decider?.name ?? "the admin"}
                {r.decided_at ? ` on ${format(new Date(r.decided_at), "dd MMM yyyy")}` : ""}
                {r.decision_note ? `: “${r.decision_note}”` : ""} (asked by {r.requester?.name ?? "Accounts"}: “{r.reason}”)
              </li>
            ))}
        </ul>
      )}

      <AskCloseDialog open={asking} onOpenChange={setAsking} order={order} short={billing.short} onDone={refresh} />
      {isAdmin && (
        <SetValueDialog open={settingValue} onOpenChange={setSettingValue} order={order} billing={billing} onDone={refresh} />
      )}
      {isAdmin && waiting && (
        <DecideCloseShort mode={deciding} onAnswer={setDeciding} onClose={() => setDeciding(null)} request={waiting} onDone={refresh} />
      )}
    </section>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className="rounded-lg bg-muted/30 px-3 py-2">
      <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={tone === "warn" ? "font-semibold text-amber-700 dark:text-amber-400" : "font-semibold"}>{value}</dd>
    </div>
  );
}

function AskCloseDialog({
  open,
  onOpenChange,
  order,
  short,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  order: any;
  short: number;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => requestCloseShort(order.id, reason.trim()),
    onSuccess: () => {
      toast.success("Sent to the admin");
      setReason("");
      onOpenChange(false);
      onDone();
    },
    onError: (err) => toast.error("Couldn't send", { description: friendlyError(err) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ask to close {order.order_no} short</DialogTitle>
          <DialogDescription>
            {inr(short)} of the order value will not be received. The admin approves or rejects; on approval the order
            closes and that amount is written off.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="close-short-reason">Reason</Label>
          <Textarea
            id="close-short-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Client agreed a discount on the last bill"
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} disabled={reason.trim().length < 5 || m.isPending}>
            {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Send to admin
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type CloseShortMode = "approve" | Answer;

/** The Admin's answer to a close short, from the order and from Approvals. */
export function DecideCloseShort({
  mode,
  onAnswer,
  onClose,
  request,
  onDone,
}: {
  mode: CloseShortMode | null;
  /** Reject or Send back pressed in the approve window: ask for the note instead. */
  onAnswer: (how: Answer) => void;
  onClose: () => void;
  request: CloseRequest;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const who = request.requester?.name ?? "Accounts";
  const m = useMutation({
    mutationFn: async (text: string) => {
      if (mode === "approve") await approveCloseRequest(request.id, text);
      else if (mode === "back") await sendBackOrderAsk("close_short", request.id, text);
      else await rejectCloseRequest(request.id, text);
    },
    onSuccess: () => {
      toast.success(mode === "approve" ? "Order closed short" : answered(mode!, who));
      setNote("");
      onClose();
      onDone();
    },
    onError: (err) => toast.error("Couldn't save", { description: friendlyError(err) }),
  });
  if (mode === "reject" || mode === "back")
    return (
      <AnswerDialog key={mode} how={mode} what="this close short" who={who} busy={m.isPending} onSend={(text) => m.mutate(text)} onClose={onClose}>
        <p className="text-sm">The order stays open.</p>
      </AnswerDialog>
    );
  return (
    <Dialog open={mode !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve and close short</DialogTitle>
          <DialogDescription>The order closes as Completed and {inr(request.short_amount)} is written off.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="close-decide-note">Note (optional)</Label>
          <Textarea id="close-decide-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" disabled={m.isPending} onClick={() => onAnswer("reject")}>
            <X className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Reject
          </Button>
          <SendBackButton disabled={m.isPending} onClick={() => onAnswer("back")} />
          <Button onClick={() => m.mutate(note.trim())} disabled={m.isPending}>
            {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Approve and close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SetValueDialog({
  open,
  onOpenChange,
  order,
  billing,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  order: any;
  billing: BillingFigures;
  onDone: () => void;
}) {
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const n = Number(value);
  const valid = value !== "" && Number.isFinite(n) && n >= billing.billed - 0.005 && Math.abs(n - billing.value) >= 0.005;
  const m = useMutation({
    mutationFn: () => setOrderValue(order.id, n, reason.trim()),
    onSuccess: (res) => {
      toast.success("Order value set", {
        description: res.status === "PaymentReceived" ? "Billed and paid in full, so the order closed." : undefined,
      });
      setValue("");
      setReason("");
      onOpenChange(false);
      onDone();
    },
    onError: (err) => toast.error("Couldn't set the value", { description: friendlyError(err) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set the value of {order.order_no}</DialogTitle>
          <DialogDescription>
            Now {inr(billing.value)}; {inr(billing.billed)} is billed. The difference is kept as an approved Extra or
            Less Amount on the order. If the bills then cover the value and are paid, the order closes by itself.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="order-value">New order value (₹)</Label>
            <Input
              id="order-value"
              type="number"
              step="0.01"
              min={billing.billed}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={String(billing.billed)}
            />
            {value !== "" && n < billing.billed - 0.005 && (
              <p className="text-xs text-destructive">It cannot be below the {inr(billing.billed)} already billed.</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="order-value-reason">Reason</Label>
            <Textarea id="order-value-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} disabled={!valid || reason.trim().length < 3 || m.isPending}>
            {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Set value
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
