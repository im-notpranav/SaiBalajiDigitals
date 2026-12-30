import { BranchTag } from "@/components/orders/BranchTag";
import { useAuth } from "@/lib/auth-store";
import { ClientName } from "@/components/common/ClientName";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ClipboardList, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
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
  fileUrl,
  PAYMENT_STATUS_LABELS,
  fetchPaymentRequest,
  formatRupees,
  formatWhen,
  nextStepFor,
  payeeName,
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
  qrOfDraft,
  readDraft,
  type QrChoice,
  type RequestDraft,
} from "./PaymentBits";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { BankSelect } from "./Banks";
import { OrderPeek } from "./OrderPeek";
import { PayPanel } from "./PayPanel";
import { QrPicture, qrWhen } from "./PayQr";
import { ExpensePanel } from "./ExpensePanel";
import { MoneyMoves } from "./MoneyMoves";
import { overdueText } from "./PaymentTimers";

/**
 * One payment request (simplified, owner 2026-12-22): how much, what for, who gets it and the
 * files, with the decision at the foot. Everything else is under "More details".
 */

const ACTION_LABELS: Record<PaymentActionName, string> = {
  APPROVE: "Accept",
  REJECT: "Reject",
  RESUBMIT: "Correct and Send Again",
  CANCEL: "Withdraw Request",
  MARK_PAID: "Mark paid",
  CLOSE: "Close",
};

const EVENT_LABELS: Record<PaymentEvent["action"], string> = {
  SUBMIT: "Raised",
  APPROVE: "Approved",
  REJECT: "Rejected",
  RETURN: "Returned for info",
  RESUBMIT: "Sent again",
  CANCEL: "Withdrawn",
  MARK_PAID: "Marked paid",
  CLOSE: "Closed",
  ATTACH: "File added",
  DETACH: "File removed",
  EXPENSE_SENT: "Expenses entered",
  EXPENSE_ACCEPTED: "Expenses accepted",
  EXPENSE_RETURNED: "Expenses sent back",
  EXTRA_PAID: "More money paid",
  MONEY_RETURNED: "Money returned",
};

/** Buttons in the order they read best; the first open one is the primary action. */
const ACTION_ORDER: PaymentActionName[] = [
  "APPROVE",
  "MARK_PAID",
  "CLOSE",
  "RESUBMIT",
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
  const role = useAuth().user?.role;
  const reviewer = role === "COST_CONTROL_MANAGER" || role === "ADMIN" || role === "OPERATIONS_HEAD";
  const [peek, setPeek] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["payment-requests", "detail", requestId],
    queryFn: () => fetchPaymentRequest(requestId!),
    enabled: requestId != null,
  });
  const r = data?.request;
  const returned = [...(data?.events ?? [])].reverse().find((e) => e.action === (r?.status === "REJECTED" ? "REJECT" : "RETURN"));
  const canPay = !!r?.actions.includes("MARK_PAID") && !r.blocked_actions?.MARK_PAID;
  // Paying has its own panel, with its own buttons.
  const actions = canPay ? [] : ACTION_ORDER.filter((a) => r?.actions.includes(a));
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
      // Straight on to paying it, when that is this person's to do (owner, 2026-12-23).
      const payNow = res.request.actions.includes("MARK_PAID");
      if (payNow) qc.setQueryData(["payment-requests", "detail", res.request.id], (old: typeof data) => (old ? { ...old, request: res.request } : old));
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      if (!payNow) onClose();
    },
    onError: (err) => toast.error("Not approved", { description: apiErrorMessage(err, "That did not work") }),
  });
  useEffect(() => {
    setBank(null);
    setPeek(false);
  }, [requestId]);
  const act = (a: PaymentActionName) => (a === "APPROVE" && !r?.fallback_reason_required ? approve.mutate() : setAction(a));

  return (
    <Dialog open={requestId != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[94dvh] max-w-xl gap-3 overflow-y-auto p-4 sm:p-5">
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
                <span className={cn("break-all font-mono", overdueText(r.overdue))}>{r.order.order_no}<BranchTag of={r.order} /></span>
                <PaymentStatusBadge status={r.status} />
              </DialogTitle>
              <DialogDescription>
                <ClientName name={r.order.client_name} />
                {r.store_names.length > 0 && ` · ${r.store_names[0]}${r.store_names.length > 1 ? ` and ${r.store_names.length - 1} more` : ""}`}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-blue-500/5 p-3">
              <div className="min-w-0">
                <div className="text-3xl font-bold tabular-nums">{formatRupees(r.amount)}</div>
                <div className="mt-0.5 text-sm">{expenseText(r)}</div>
              </div>
              <div className="min-w-0 text-sm sm:text-right">
                <div className="font-medium">{payeeName(r)}</div>
                {r.payee && <div className="text-xs text-muted-foreground">Asked by {r.requester.name}</div>}
                {r.upi_id ? <button
                  type="button"
                  aria-label={`Copy ${UPI_METHOD_LABELS[r.upi_method]}`}
                  className="inline-flex max-w-full items-center gap-1.5 rounded font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    void navigator.clipboard?.writeText(r.upi_id!);
                    toast.success(`${UPI_METHOD_LABELS[r.upi_method]} copied`);
                  }}
                >
                  <span className="as-typed break-all">{payeeText(r)}</span>
                  <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </button> : r.qr && !canPay ? <QrPicture src={fileUrl(r.qr.url)} name={payeeName(r)} className="mt-1 h-20 w-20 sm:ml-auto" /> : <div className="text-xs text-muted-foreground">{payeeText(r)}</div>}
              </div>
            </div>
            {r.qr?.changed && !canPay && (
              <p className="flex items-start gap-1.5 rounded-xl border border-orange-400/60 bg-orange-500/10 px-3 py-2 text-sm">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-500" aria-hidden /> The QR was changed after the request was made. {qrWhen(r.qr)}.
              </p>
            )}
            {reviewer && !r.order.is_general && (
              <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setPeek(true)}>
                <ClipboardList className="mr-1.5 h-4 w-4" aria-hidden /> View Order Details
              </Button>
            )}

            {(r.status === "INFO_REQUESTED" || r.status === "REJECTED") && returned?.note && (
              <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
                <span className="font-medium">{returned.actor?.name ?? "A reviewer"} {r.status === "REJECTED" ? "rejected it" : "asked"}:</span> {returned.note}
              </p>
            )}
            {r.order_money?.over_value && (
              <p className="flex items-center gap-1.5 text-sm text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> Requests on this order add up to more than its value.
              </p>
            )}

            <ExpensePanel key={`${r.id}-${r.expense.sent_at}`} request={r} />
            <MoneyMoves key={`money-${r.id}`} request={r} />
            <AttachmentsPanel request={r} attachments={data?.attachments ?? []} />

            <details className="group rounded-xl border">
              <summary className="cursor-pointer select-none rounded-xl px-4 py-2.5 text-sm font-medium hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">More details</summary>
              <div className="grid gap-4 border-t p-4">
                {r.order_money && <OrderMoneyPanel request={r} />}
                <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                  {r.work_job && <Row label="Field job">{r.work_job.work_details} · {formatJobDates(r.work_job.start_date, r.work_job.start_date)}</Row>}
                  <Row label="Requested by">{r.requester.name} · {roleLabel(r.requester.role)}{r.requester.phone ? ` · ${r.requester.phone}` : ""}</Row>
                  <Row label="Details">{r.order.is_general ? "General expense, no bill needed" : r.bill_details_required ? "Bill and expenses needed before closing" : "Not needed, the bill came with the request"}</Row>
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

            {canPay ? (
              <PayPanel key={r.id} request={r} onPaid={onClose} onReject={r.actions.includes("REJECT") ? () => setAction("REJECT") : undefined} />
            ) : actions.length > 0 ? (
              <div className="space-y-3 border-t pt-4">
                {picksBank && !r.fallback_reason_required && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="pr-bank">Pay from</Label>
                    <BankSelect id="pr-bank" value={bank} onChange={setBank} paying={r.amount} />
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
            <OrderPeek order={peek ? r.order : null} onClose={() => setPeek(false)} />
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

/** Confirm an action, collecting what it needs: a reason, the bank, or corrections. */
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
  const [bank, setBank] = useState<number | null>(null);
  const [draft, setDraft] = useState<RequestDraft>(draftFrom(request));
  const [error, setError] = useState<string | null>(null);
  const me = useAuth().user?.id;
  const byName = !!request.payee && request.payee.id == null;
  const paidTo = request.payee ?? request.requester;
  /** Who can be paid on a QR: someone given by name, or field staff on their saved one. */
  const qr: QrChoice | undefined = byName
    ? { kind: "photo", name: payeeName(request), kept: request.qr }
    : paidTo.role !== "CSM"
      ? { kind: "saved", name: paidTo.name, qr: request.saved_qr, own: paidTo.id === me }
      : undefined;

  useEffect(() => {
    if (!action) return;
    setNote("");
    setBank(null);
    setDraft(draftFrom(request));
    setError(null);
    // Only when the window opens: saving a QR in it reloads the request, and must not undo what was typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, request.id]);

  const run = useMutation({
    mutationFn: async (data: Record<string, unknown>) =>
      paymentAction(request.id, action!, action === "RESUBMIT" ? { ...data, qr: await qrOfDraft(draft, qr) } : data),
    onSuccess: (res) => {
      toast.success(
        `Request on ${res.request.order.order_no}: ${PAYMENT_STATUS_LABELS[res.request.status]}`,
      );
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error && !("response" in err) ? err.message : apiErrorMessage(err, "That did not work")),
  });

  if (!action) return null;
  const picksBank = action === "APPROVE" && request.status === "CCM_REVIEW";
  /** Money left over, or overspent: closing says how it was settled. */
  const balance = action === "CLOSE" ? (request.expense.balance ?? 0) : 0;
  const reasonRequired = request.fallback_reason_required || balance !== 0 ||
    action === "REJECT";
  /** Someone given by name may still have no number: Cost Control enters it when paying. */
  const numberOptional = byName;
  // Asking for more, or a new payee, sends a returned request back to the start (GAP-D02).
  const read = action === "RESUBMIT" ? readDraft(draft, qr, numberOptional) : null;
  const restartsReview =
    request.status !== "REJECTED" &&
    !!read &&
    "input" in read &&
    (read.input.amount > request.amount + 0.005 ||
      read.input.upi_method !== request.upi_method ||
      read.input.upi_id !== request.upi_id ||
      !!draft.qr_file ||
      (read.input.upi_method === "QR" && !!request.qr?.changed));

  const submit = () => {
    setError(null);
    if (action === "RESUBMIT" && read) {
      if ("error" in read) return setError(read.error);
      return run.mutate({ ...read.input, note: note.trim() || null });
    }
    if (picksBank && !bank) return setError("Choose the bank this is paid from.");
    if (reasonRequired && !note.trim()) return setError(balance ? "Say how the balance was settled." : "Give a reason.");
    run.mutate({ note: note.trim() || null, ...(picksBank ? { bank_id: bank } : {}), ...(balance ? { balance_note: note.trim() } : {}) });
  };

  const descriptions: Record<PaymentActionName, string> = {
    APPROVE:
      request.status === "ADMIN_REVIEW" && !request.order.is_general
        ? "It moves on to Cost Control for their approval."
        : "It moves to payment pending. Pay it, then mark it paid here.",
    REJECT:
      request.status === "PAYMENT_PENDING"
        ? "Only do this if the money has not been sent. The requester is told why, and can correct it and send it again."
        : "The requester is told why, and can correct it and send it again.",
    RESUBMIT: request.status === "REJECTED"
      ? "Correct the details and send it again. Review starts from the beginning. Files can be changed on the request itself."
      : "Correct the details and send it back to the same reviewer. Asking for more, or changing where it is paid, starts review again from the beginning.",
    CANCEL: "Withdraw this request. Nobody has approved it yet.",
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
              <BankSelect id="pr-act-bank" value={bank} onChange={setBank} paying={request.amount} />
            </div>
          )}
          {action === "RESUBMIT" && <RequestFields draft={draft} onChange={setDraft} numberOptional={numberOptional} qr={qr} />}
          {restartsReview && (
            <div className="flex items-start gap-1.5 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              This asks for more or changes where it is paid, so review starts again from the
              beginning.
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="pr-note">
              {balance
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
