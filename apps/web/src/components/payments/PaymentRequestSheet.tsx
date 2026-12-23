import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth-store";
import { ClientName } from "@/components/common/ClientName";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiErrorMessage, formatJobDates } from "@/api/allocation";
import {
  expenseText,
  PAYMENT_STATUS_LABELS,
  fetchPaymentRequest,
  formatRupees,
  formatWhen,
  nextStepFor,
  roleLabel,
  paymentAction,
  type PaymentActionName,
  type PaymentEvent,
  type PaymentRequest,
} from "@/api/payments";
import {
  PaymentStatusBadge,
  RequestFields,
  UPI_METHOD_LABELS,
  draftFrom,
  payeeText,
  readDraft,
  type RequestDraft,
} from "./PaymentBits";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { BankSelect } from "./Banks";
import { ExpensePanel } from "./ExpensePanel";
import { overdueText } from "./PaymentTimers";

/**
 * One payment request (simplified, owner 2026-12-22): how much, what for, who gets it and the
 * files, with the decision at the foot. Everything else is under "More details".
 */

const ACTION_LABELS: Record<PaymentActionName, string> = {
  APPROVE: "Approve",
  REJECT: "Reject",
  RETURN: "Return for info",
  RESUBMIT: "Correct and resubmit",
  CANCEL: "Cancel request",
  MARK_PAID: "Mark paid",
  CLOSE: "Close",
};

const EVENT_LABELS: Record<PaymentEvent["action"], string> = {
  SUBMIT: "Raised",
  APPROVE: "Approved",
  REJECT: "Rejected",
  RETURN: "Returned for info",
  RESUBMIT: "Resubmitted",
  CANCEL: "Cancelled",
  MARK_PAID: "Marked paid",
  CLOSE: "Closed",
  ATTACH: "File added",
  DETACH: "File removed",
  EXPENSE_SENT: "Expenses entered",
  EXPENSE_ACCEPTED: "Expenses accepted",
  EXPENSE_RETURNED: "Expenses sent back",
};

/** Buttons in the order they read best; the first open one is the primary action. */
const ACTION_ORDER: PaymentActionName[] = [
  "APPROVE",
  "MARK_PAID",
  "CLOSE",
  "RESUBMIT",
  "RETURN",
  "REJECT",
  "CANCEL",
];

export function PaymentRequestSheet({
  requestId,
  onClose,
}: {
  requestId: number | null;
  onClose: () => void;
}) {
  const [action, setAction] = useState<PaymentActionName | null>(null);
  const isCostControl = useAuth().user?.role === "COST_CONTROL_MANAGER";
  const { data, isLoading } = useQuery({
    queryKey: ["payment-requests", "detail", requestId],
    queryFn: () => fetchPaymentRequest(requestId!),
    enabled: requestId != null,
  });
  const r = data?.request;
  const returned = [...(data?.events ?? [])].reverse().find((e) => e.action === "RETURN");
  const actions = ACTION_ORDER.filter((a) => r?.actions.includes(a));
  // Held-up actions show disabled with the reason beside them; the API refuses them too.
  const blocked = r?.blocked_actions ?? {};
  const blockedReasons = [...new Set(actions.map((a) => blocked[a]).filter(Boolean))] as string[];

  const [bank, setBank] = useState<number | null>(null);
  const qc = useQueryClient();
  /** Approving at Cost Control's stage is what sends the money out, so it names the bank. */
  const picksBank = r?.status === "CCM_REVIEW" && actions.includes("APPROVE");
  // The usual approval needs no second window: the bank is picked here.
  const approve = useMutation({
    mutationFn: () => paymentAction(r!.id, "APPROVE", { bank_id: bank }),
    onSuccess: (res) => {
      toast.success(`Request on ${res.request.order.order_no}: ${PAYMENT_STATUS_LABELS[res.request.status]}`);
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      onClose();
    },
    onError: (err) => toast.error("Not approved", { description: apiErrorMessage(err, "That did not work") }),
  });
  useEffect(() => setBank(null), [requestId]);
  const act = (a: PaymentActionName) => (a === "APPROVE" && !r?.fallback_reason_required ? approve.mutate() : setAction(a));

  return (
    <Dialog open={requestId != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        {isLoading || !r ? (
          <>
            <DialogTitle className="sr-only">Payment request</DialogTitle>
            <div className="flex h-40 items-center justify-center text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading" />
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                <span className={cn("break-all font-mono", overdueText(r.overdue))}>{r.order.order_no}</span>
                <PaymentStatusBadge status={r.status} />
              </DialogTitle>
              <DialogDescription>
                <ClientName name={r.order.client_name} />
                {r.store_names.length > 0 && ` · ${r.store_names[0]}${r.store_names.length > 1 ? ` and ${r.store_names.length - 1} more` : ""}`}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-blue-500/5 p-4">
              <div className="min-w-0">
                <div className="text-3xl font-bold tabular-nums">{formatRupees(r.amount)}</div>
                <div className="mt-0.5 text-sm">{expenseText(r)}</div>
              </div>
              <div className="min-w-0 text-sm sm:text-right">
                <div className="font-medium">{r.requester.name}</div>
                <button
                  type="button"
                  aria-label={`Copy ${UPI_METHOD_LABELS[r.upi_method]}`}
                  className="inline-flex max-w-full items-center gap-1.5 rounded font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    void navigator.clipboard?.writeText(r.upi_id);
                    toast.success(`${UPI_METHOD_LABELS[r.upi_method]} copied`);
                  }}
                >
                  <span className="break-all">{payeeText(r)}</span>
                  <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </button>
              </div>
            </div>

            {r.status === "INFO_REQUESTED" && returned?.note && (
              <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
                <span className="font-medium">{returned.actor?.name ?? "A reviewer"} asked:</span> {returned.note}
              </p>
            )}
            {r.order_money?.over_value && (
              <p className="flex items-center gap-1.5 text-sm text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> Requests on this order add up to more than its value.
              </p>
            )}

            <ExpensePanel key={`${r.id}-${r.expense.sent_at}`} request={r} />
            <AttachmentsPanel request={r} attachments={data?.attachments ?? []} />

            <details className="group rounded-xl border">
              <summary className="cursor-pointer select-none rounded-xl px-4 py-2.5 text-sm font-medium hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">More details</summary>
              <div className="grid gap-4 border-t p-4">
                {r.order_money && <OrderMoneyPanel request={r} />}
                <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                  {isCostControl && (
                    <Row label="Order">
                      <Link to="/cost-control/orders/$id" params={{ id: String(r.order.id) }} className="font-medium text-primary hover:underline">
                        View Order
                      </Link>
                    </Row>
                  )}
                  {r.work_job && <Row label="Field job">{r.work_job.work_details} · {formatJobDates(r.work_job.start_date, r.work_job.start_date)}</Row>}
                  <Row label="Requested by">{r.requester.name} · {roleLabel(r.requester.role)}{r.requester.phone ? ` · ${r.requester.phone}` : ""}</Row>
                  <Row label="Details">{r.bill_details_required ? "Bill and expenses needed before closing" : "Not needed"}</Row>
                  {r.remarks && <Row label="Notes">{r.remarks}</Row>}
                  {r.bank && <Row label="Paid from">{r.bank.short_name}</Row>}
                  {r.paid_at && <Row label="Paid">{formatRupees(r.paid_amount)}{r.payment_reference ? ` · ref ${r.payment_reference}` : ""} · {r.payer?.name} · {formatWhen(r.paid_at)}</Row>}
                </dl>
                <ol className="grid gap-3 border-l pl-4" aria-label="History">
                  {(data?.events ?? []).map((e) => (
                    <li key={e.id} className="relative text-sm">
                      <span className="absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full bg-primary/70" aria-hidden />
                      <span className="font-medium">{EVENT_LABELS[e.action]}</span>
                      <span className="text-muted-foreground"> · {e.actor?.name ?? "—"} · {formatWhen(e.created_at)}</span>
                      {e.note && <div className="text-muted-foreground">{e.note}</div>}
                    </li>
                  ))}
                </ol>
              </div>
            </details>

            {actions.length > 0 ? (
              <div className="space-y-3 border-t pt-4">
                {picksBank && !r.fallback_reason_required && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="pr-bank">Pay from</Label>
                    <BankSelect id="pr-bank" value={bank} onChange={setBank} />
                  </div>
                )}
                {blockedReasons.map((why) => (
                  <p key={why} className="text-xs text-muted-foreground">{why}</p>
                ))}
                <DialogFooter className="flex-row flex-wrap justify-end gap-2 sm:space-x-0">
                  {[...actions].reverse().map((a) => (
                    <Button
                      key={a}
                      variant={a === actions[0] ? "default" : a === "REJECT" ? "destructive" : "outline"}
                      disabled={!!blocked[a] || approve.isPending || (a === "APPROVE" && picksBank && !r.fallback_reason_required && !bank)}
                      title={blocked[a]}
                      onClick={() => act(a)}
                    >
                      {ACTION_LABELS[a]}
                    </Button>
                  ))}
                </DialogFooter>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{nextStepFor(r)}</p>
            )}

            <ActionDialog
              request={r}
              action={action}
              onClose={() => setAction(null)}
              onReject={actions.includes("REJECT") && !blocked.REJECT ? () => setAction("REJECT") : undefined}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function OrderMoneyPanel({ request }: { request: PaymentRequest }) {
  const m = request.order_money!;
  return (
    <div
      className={cn(
        "rounded-xl border p-3",
        m.over_value && "border-destructive/40 bg-destructive/5",
      )}
    >
      <div className="grid grid-cols-3 gap-2 text-center">
        <Stat label="Order value" value={formatRupees(m.order_value)} />
        <Stat label={`Asked (${m.requests})`} value={formatRupees(m.requested)} />
        <Stat label="Paid out" value={formatRupees(m.paid)} />
      </div>
      {m.over_value && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5" /> Requests on this order add up to more than its
          value.
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-semibold tabular-nums">{value}</div>
    </div>
  );
}

/** Confirm an action, collecting what it needs: a reason, the payment reference, or corrections. */
function ActionDialog({
  request,
  action,
  onClose,
  onReject,
}: {
  request: PaymentRequest;
  action: PaymentActionName | null;
  onClose: () => void;
  /** Set when this viewer may reject: the approve window then offers it, and asks for the reason. */
  onReject?: () => void;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [paidAmount, setPaidAmount] = useState("");
  const [bank, setBank] = useState<number | null>(null);
  const [draft, setDraft] = useState<RequestDraft>(draftFrom(request));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!action) return;
    setNote("");
    setReference("");
    setBank(null);
    setPaidAmount(String(request.amount));
    setDraft(draftFrom(request));
    setError(null);
  }, [action, request]);

  const run = useMutation({
    mutationFn: (data: Record<string, unknown>) => paymentAction(request.id, action!, data),
    onSuccess: (res) => {
      toast.success(
        `Request on ${res.request.order.order_no}: ${PAYMENT_STATUS_LABELS[res.request.status]}`,
      );
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      onClose();
    },
    onError: (err) => setError(apiErrorMessage(err, "That did not work")),
  });

  if (!action) return null;
  const paid = Number(paidAmount);
  const paysShort = action === "MARK_PAID" && Number.isFinite(paid) && paid > 0 && paid < request.amount - 0.005;
  const picksBank = action === "APPROVE" && request.status === "CCM_REVIEW";
  /** Money left over, or overspent: closing says how it was settled. */
  const balance = action === "CLOSE" ? (request.expense.balance ?? 0) : 0;
  const reasonRequired = request.fallback_reason_required || balance !== 0 ||
    action === "REJECT" ||
    action === "RETURN" ||
    (action === "CANCEL" && !request.is_mine) ||
    paysShort;
  // Asking for more, or a new payee, sends a returned request back to the start (GAP-D02).
  const read = action === "RESUBMIT" ? readDraft(draft) : null;
  const restartsReview =
    !!read &&
    "input" in read &&
    (read.input.amount > request.amount + 0.005 ||
      read.input.upi_method !== request.upi_method ||
      read.input.upi_id !== request.upi_id);

  const submit = () => {
    setError(null);
    if (action === "RESUBMIT" && read) {
      if ("error" in read) return setError(read.error);
      return run.mutate({ ...read.input, note: note.trim() || null });
    }
    if (action === "MARK_PAID") {
      if (!Number.isFinite(paid) || paid <= 0) return setError("Enter the amount paid.");
      if (paid > request.amount)
        return setError(`Cannot pay more than the ${formatRupees(request.amount)} asked for.`);
      if (reference.trim() && reference.trim().length < 4)
        return setError("Enter the full UTR or bank reference, or leave it blank.");
      if (request.fallback_reason_required && !note.trim()) return setError("Give a reason for covering Cost Control.");
      if (paysShort && !note.trim())
        return setError(`Say why ${formatRupees(request.amount - paid)} less than asked is being paid.`);
      return run.mutate({
        paid_amount: paid,
        payment_reference: reference.trim() || null,
        note: note.trim() || null,
      });
    }
    if (picksBank && !bank) return setError("Choose the bank this is paid from.");
    if (reasonRequired && !note.trim()) return setError(balance ? "Say how the balance was settled." : "Give a reason.");
    run.mutate({ note: note.trim() || null, ...(picksBank ? { bank_id: bank } : {}), ...(balance ? { balance_note: note.trim() } : {}) });
  };

  const descriptions: Record<PaymentActionName, string> = {
    APPROVE:
      request.status === "ADMIN_REVIEW"
        ? "It moves on to Cost Control for their approval."
        : "It moves to payment pending. Pay it, then mark it paid here.",
    REJECT:
      request.status === "PAYMENT_PENDING"
        ? "Reject this approved request. Only do this if the money has not been sent. The requester is told why, and it cannot be reopened."
        : "The requester is told why. A rejected request cannot be reopened.",
    RETURN: "It goes back to the requester to correct and resubmit. Say what is missing.",
    RESUBMIT:
      "Correct the details and send it back to the same reviewer. Asking for more, or changing where it is paid, starts review again from the beginning.",
    CANCEL: request.is_mine ? "Withdraw this request." : "Cancel this request. The requester is told why.",
    MARK_PAID: `Record the payment to ${payeeText(request)}.`,
    CLOSE: "Close the request once the payment and paperwork are settled.",
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {ACTION_LABELS[action]} · {request.order.order_no}
          </DialogTitle>
          <DialogDescription>{descriptions[action]}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {picksBank && (
            <div className="grid gap-1.5">
              <Label htmlFor="pr-act-bank">Pay from</Label>
              <BankSelect id="pr-act-bank" value={bank} onChange={setBank} />
            </div>
          )}
          {action === "RESUBMIT" && <RequestFields draft={draft} onChange={setDraft} />}
          {restartsReview && (
            <div className="flex items-start gap-1.5 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              This asks for more or changes where it is paid, so review starts again from the
              beginning.
            </div>
          )}
          {action === "MARK_PAID" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="pr-paid">Amount paid (₹)</Label>
                <Input
                  id="pr-paid"
                  inputMode="decimal"
                  value={paidAmount}
                  onChange={(e) => setPaidAmount(e.target.value.replace(/[^\d.]/g, ""))}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="pr-ref">
                  UTR / reference <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id="pr-ref"
                  value={reference}
                  maxLength={64}
                  onChange={(e) => setReference(e.target.value)}
                />
              </div>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="pr-note">
              {paysShort
                ? `Why ${formatRupees(request.amount - paid)} less is paid`
                : balance
                  ? `How the ${formatRupees(Math.abs(balance))} ${balance > 0 ? "left over" : "overspent"} was settled`
                : reasonRequired
                  ? "Reason"
                  : "Note (optional)"}
            </Label>
            <Textarea
              id="pr-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {error && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Back
          </Button>
          {action === "APPROVE" && onReject && (
            <Button variant="destructive" onClick={onReject} disabled={run.isPending}>
              Reject
            </Button>
          )}
          <Button
            onClick={submit}
            disabled={run.isPending}
            variant={action === "REJECT" || action === "CANCEL" ? "destructive" : "default"}
          >
            {run.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {ACTION_LABELS[action]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
