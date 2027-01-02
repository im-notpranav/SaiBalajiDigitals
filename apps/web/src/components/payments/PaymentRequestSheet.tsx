import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, ClipboardList, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ClientName } from "@/components/common/ClientName";
import { BranchTag } from "@/components/orders/BranchTag";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiErrorMessage } from "@/api/allocation";
import {
  PAYMENT_STATUS_LABELS,
  expenseText,
  fetchPaymentRequest,
  fileUrl,
  formatRupees,
  formatWhen,
  nextStepFor,
  payeeName,
  paymentAction,
  roleLabel,
  type PaymentActionName,
  type PaymentEvent,
  type PaymentRequest,
  type PaymentRequestDetail,
} from "@/api/payments";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { leftToPay } from "@/lib/payment-due";
import { spacedMobile } from "@/lib/upi";
import { cn } from "@/lib/utils";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { ExpensePanel } from "./ExpensePanel";
import { MoneyMoves } from "./MoneyMoves";
import { OrderPeek } from "./OrderPeek";
import { ACTION_LABELS, PaymentActionDialog } from "./PaymentActionDialog";
import { CopyButton, PaymentStatusBadge, SEND_BACK, UPI_METHOD_LABELS, payeeText } from "./PaymentBits";
import { PayPanel, PayTarget } from "./PayPanel";
import { QrPicture, qrWhen } from "./PayQr";
import { TimerChips } from "./PaymentTimers";

/**
 * One payment request in a single box that needs no scrolling on a laptop (owner, 2027-01-01): plain
 * "label: value" lines, the decision always at the foot, and the files, expenses and history in tabs
 * inside the same box. Cost Control approve and pay it here in one step, with the QR beside the
 * details, ready to scan (owner, 2027-01-02).
 */

const EVENT_LABELS: Record<PaymentEvent["action"], string> = {
  SUBMIT: "Raised",
  APPROVE: "Approved",
  REJECT: "Rejected",
  RETURN: "Sent back",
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
const ACTION_ORDER: PaymentActionName[] = ["APPROVE", "MARK_PAID", "CLOSE", "RESUBMIT", "RETURN", "REJECT", "CANCEL"];

type Tab = "details" | "files" | "money" | "history";

/** On a laptop the other tabs lie over the details, so the box keeps one size. */
const OVER = "mt-0 sm:absolute sm:inset-0 sm:overflow-y-auto";

export function PaymentRequestSheet({ requestId, onClose }: { requestId: number | null; onClose: () => void }) {
  const [action, setAction] = useState<PaymentActionName | null>(null);
  const [peek, setPeek] = useState(false);
  const [tab, setTab] = useState<Tab>("details");
  /** Paid on the number though the person has a QR. The QR is the chosen way (owner, 2027-01-02). */
  const [onNumber, setOnNumber] = useState(false);
  const [more, setMore] = useState(false);
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["payment-requests", "detail", requestId],
    queryFn: () => fetchPaymentRequest(requestId!),
    enabled: requestId != null,
  });
  const r = data?.request;
  const canPay = !!r?.actions.includes("MARK_PAID") && !r.blocked_actions?.MARK_PAID;
  /** At Cost Control's review: it can be approved and paid in one step, or only approved. */
  const approving = r?.status === "CCM_REVIEW" && r.actions.includes("APPROVE") && !r.blocked_actions?.APPROVE;
  const paying = canPay || approving;
  const savedQr = paying ? (r?.saved_qr ?? null) : null;
  const qr = r?.qr ?? (onNumber ? null : savedQr);
  /** Large enough to scan until it is paid; small after that, so nobody pays it again. */
  const scan = paying || (!!qr && !r?.paid_at);
  // Paying has its own form, with its own buttons.
  const actions = paying ? [] : ACTION_ORDER.filter((a) => r?.actions.includes(a));
  // Held-up actions show disabled with the reason beside them; the API refuses them too.
  const blocked = r?.blocked_actions ?? {};
  // Correcting opens all the same when only the bill is missing: it is added in there.
  const heldUp = (a: PaymentActionName) => !!blocked[a] && !(a === "RESUBMIT" && r?.attachment_counts.BILL === 0);
  const reasons = [...new Set(actions.map((a) => blocked[a]).filter(Boolean))] as string[];

  const approve = useMutation({
    mutationFn: () => paymentAction(r!.id, "APPROVE"),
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
    setOnNumber(false);
    setMore(false);
    setPeek(false);
    setAction(null);
    setTab("details");
  }, [requestId]);
  const act = (a: PaymentActionName) => (a === "APPROVE" && !r?.fallback_reason_required ? approve.mutate() : setAction(a));

  const files = data?.attachments.length ?? 0;
  const hasMoney = !!r && (r.expense.amount != null || r.expense.can_send || r.money.can_record || r.money.moves.length > 0);
  const moneyWaits = !!r && (r.expense.can_send || r.expense.can_check);
  const addsBill = !!r?.bill_missing && r.attach_kinds.includes("BILL");
  const waiting = r?.timers.filter((t) => t.kind !== "BILL") ?? [];

  return (
    <Dialog open={requestId != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn("flex max-h-[calc(100dvh-1rem)] max-w-4xl flex-col gap-0 p-0 sm:overflow-hidden sm:p-0", scan && "max-w-5xl")}>
        {isLoading || !r || !data ? (
          <>
            <DialogTitle className="sr-only">Payment request</DialogTitle>
            <DialogDescription className="sr-only">Loading the request.</DialogDescription>
            <div className="flex h-40 items-center justify-center text-muted-foreground">
              {isLoading ? <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading" /> : "This request could not be opened."}
            </div>
          </>
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-col max-sm:min-h-fit">
            <div className="grid gap-2 border-b px-4 pb-2 pt-3">
              <div className="flex flex-wrap items-center gap-2 pr-8">
                <DialogTitle className="pr-0 text-base">Payment Request {r.id}</DialogTitle>
                <PaymentStatusBadge status={r.status} />
                <TimerChips timers={waiting} />
              </div>
              <DialogDescription className="sr-only">
                {formatRupees(r.amount)} for {payeeName(r)} on order {r.order.order_no}
              </DialogDescription>
              <TabsList className="justify-self-start">
                <TabsTrigger value="details">Details</TabsTrigger>
                <TabsTrigger value="files">
                  Files ({files}) {r.bill_missing && <Dot label="Bill missing" />}
                </TabsTrigger>
                {hasMoney && (
                  <TabsTrigger value="money">
                    Expenses {moneyWaits && <Dot label="Waiting for you" />}
                  </TabsTrigger>
                )}
                <TabsTrigger value="history">History ({data.events.length})</TabsTrigger>
              </TabsList>
            </div>

            <div className="min-h-0 px-4 py-3 sm:overflow-y-auto">
              <Alerts request={r} events={data.events} />
              <div className="relative sm:min-h-64">
                <TabsContent value="details" forceMount className="mt-0 max-sm:data-[state=inactive]:hidden sm:data-[state=inactive]:invisible">
                  <div className={cn("grid gap-4", scan && "md:grid-cols-[minmax(0,1fr)_15rem]")}>
                    {paying && (
                      <Button type="button" variant="ghost" size="sm" className="order-2 justify-self-center md:hidden" aria-expanded={more} onClick={() => setMore((v) => !v)}>
                        {more ? "Hide Details" : "More Details"} <ChevronDown className={cn("transition-transform", more && "rotate-180")} aria-hidden />
                      </Button>
                    )}
                    {/* On a phone the one who pays sees whom, how much and the QR first; the rest opens below. */}
                    <div className={cn("min-w-0", paying && "max-md:order-3", paying && !more && "max-md:hidden")}>
                      <Details request={r} narrow={scan} bank={data.payee_bank} onPeek={() => setPeek(true)} />
                    </div>
                    {scan && <PayTarget request={r} qr={qr} onPick={savedQr && !r.qr && r.upi_id ? (on) => setOnNumber(on === "NUMBER") : undefined} />}
                  </div>
                </TabsContent>
                <TabsContent value="files" className={OVER}>
                  <AttachmentsPanel request={r} attachments={data.attachments} />
                </TabsContent>
                {hasMoney && (
                  <TabsContent value="money" className={cn(OVER, "space-y-2")}>
                    <ExpensePanel key={`${r.id}-${r.expense.sent_at}`} request={r} />
                    <MoneyMoves key={`money-${r.id}`} request={r} />
                  </TabsContent>
                )}
                <TabsContent value="history" className={OVER}>
                  <ol className="ml-1.5 grid gap-2.5 border-l pl-4" aria-label="History">
                    {data.events.map((e) => (
                      <li key={e.id} className="relative text-sm">
                        <span className="absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full bg-primary/70" aria-hidden />
                        <span className="font-medium">{EVENT_LABELS[e.action]}</span>
                        <span className="text-muted-foreground"> · {e.actor?.name ?? "—"} · {formatWhen(e.created_at)}</span>
                        {e.note && <div className="as-typed break-words text-muted-foreground">{e.note}</div>}
                      </li>
                    ))}
                  </ol>
                </TabsContent>
              </div>
            </div>

            <div className={cn("grid gap-2 border-t bg-background px-4 py-3", !paying && "max-sm:sticky max-sm:bottom-0")}>
              {paying ? (
                <PayPanel
                  key={`${r.id}-${approving}`}
                  request={r}
                  qr={qr}
                  approving={approving}
                  onDone={onClose}
                  onReject={r.actions.includes("REJECT") ? () => setAction("REJECT") : undefined}
                  onReturn={r.actions.includes("RETURN") ? () => setAction("RETURN") : undefined}
                />
              ) : (
                <>
                  {reasons.map((why) => (
                    <p key={why} className="text-xs text-muted-foreground">{why}</p>
                  ))}
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <p className="text-sm text-muted-foreground">{nextStepFor(r)}</p>
                    <div data-dialog-footer="" className="ml-auto flex flex-wrap justify-end gap-2">
                      {addsBill && tab !== "files" && <TabButton onClick={() => setTab("files")}>Add Bill</TabButton>}
                      {moneyWaits && tab !== "money" && <TabButton onClick={() => setTab("money")}>{r.expense.can_check ? "Check Expenses" : "Enter Expenses"}</TabButton>}
                      {[...actions].reverse().map((a) => (
                        <Button
                          key={a}
                          variant={a === "REJECT" ? "destructive" : a === actions[0] ? "default" : "outline"}
                          className={cn(a === "RETURN" && SEND_BACK)}
                          disabled={heldUp(a) || approve.isPending}
                          title={blocked[a]}
                          onClick={() => act(a)}
                        >
                          {ACTION_LABELS[a]}
                        </Button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>

            <PaymentActionDialog request={r} action={action} attachments={data.attachments} toCorrect={cameBack(r, data.events)?.note} onClose={() => setAction(null)} />
            <OrderPeek order={peek ? r.order : null} onClose={() => setPeek(false)} />
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TabButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="outline" className={SEND_BACK} onClick={onClick}>
      {children}
    </Button>
  );
}

const Dot = ({ label }: { label: string }) => (
  <span className="ml-1.5 h-2 w-2 rounded-full bg-orange-500" role="img" aria-label={label} title={label} />
);

/** The decision that sent it back to the requester, with its note. */
function cameBack(r: PaymentRequest, events: PaymentEvent[]) {
  const why = r.status === "REJECTED" ? "REJECT" : r.status === "INFO_REQUESTED" ? "RETURN" : null;
  return why ? events.filter((e) => e.action === why).at(-1) : undefined;
}

/** What must be read before deciding: why it came back, and anything wrong with the money. */
function Alerts({ request: r, events }: { request: PaymentRequest; events: PaymentEvent[] }) {
  const back = cameBack(r, events);
  return (
    <>
      {back?.note && (
        <Alert>
          <span className="font-semibold">{back.action === "REJECT" ? "Rejected" : "Sent Back"} By {back.actor?.name ?? "The Reviewer"}:</span> <LongText text={back.note} />
        </Alert>
      )}
      {r.qr?.changed && <Alert>The QR was changed after the request was made. {qrWhen(r.qr)}. Check with {payeeName(r)} before paying.</Alert>}
      {r.order_money?.over_value && <Alert>Requests on this order add up to more than its value.</Alert>}
    </>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="mb-2 flex items-start gap-2 rounded-lg border border-orange-400/60 bg-orange-500/10 px-3 py-1.5 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-500" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Typed text kept to two lines, with the rest one click away, so a long note does not stretch the box. */
function LongText({ text }: { text: string }) {
  if (text.length <= 90 && !text.includes("\n")) return <span className="as-typed break-words">{text}</span>;
  return (
    <span className="inline-block max-w-full align-top">
      <span className="as-typed line-clamp-2 break-words">{text}</span>
      <Popover>
        <PopoverTrigger className="rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Read All</PopoverTrigger>
        <PopoverContent align="start" className="max-h-72 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto text-sm">
          <p className="as-typed whitespace-pre-wrap break-words">{text}</p>
        </PopoverContent>
      </Popover>
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words font-medium">{children}</dd>
    </div>
  );
}

/** What the bill still needs, in a few words. */
function billText(r: PaymentRequest): string {
  if (r.order.is_general) return "Not needed";
  if (!r.bill_missing) return "Given";
  if (r.bill_due_by) return `Needed by ${new Date(r.bill_due_by).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`;
  return r.bill_details_required ? "Needed after payment" : "Needed with the request";
}

/** `narrow`: the QR stands beside it. */
function Details({ request: r, narrow, bank, onPeek }: { request: PaymentRequest; narrow: boolean; bank: PaymentRequestDetail["payee_bank"]; onPeek: () => void }) {
  const role = useAuth().user?.role;
  const reviewer = role === "COST_CONTROL_MANAGER" || role === "ADMIN" || isOverseer(role);
  const person = r.payee ?? r.requester;
  const money = r.order_money;
  const left = leftToPay(r);
  const account = bank && [bank.bank_name, bank.account_name, bank.ifsc].filter(Boolean).join(" · ");
  return (
    <div className={cn("grid text-sm", narrow ? "lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-x-6" : "sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:gap-x-6")}>
      <dl>
        <Row label="Person">{person.name}{person.role && <span className="font-normal text-muted-foreground"> · {roleLabel(person.role)}</span>}</Row>
        <Row label="CSM">{r.order.creator_name ?? "—"}</Row>
        <Row label="Work">
          <ClientName name={r.order.client_name} />
          {r.work_job?.work_details && <> <LongText text={r.work_job.work_details} /></>}
        </Row>
        <Row label="Work Area">{r.work_area || r.store_names.length ? <LongText text={[r.work_area, r.store_names.join(", ")].filter(Boolean).join(" · ")} /> : "—"}</Row>
        <Row label="Order No">
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="break-all font-mono">{r.order.order_no}<BranchTag of={r.order} /></span>
            {reviewer && !r.order.is_general && (
              <button type="button" onClick={onPeek} className="inline-flex items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <ClipboardList className="h-3.5 w-3.5" aria-hidden /> View Order
              </button>
            )}
          </span>
        </Row>
        <Row label="Purpose"><LongText text={expenseText(r)} /></Row>
        <Row label="Amount"><span className="text-2xl font-bold leading-7 tabular-nums">{formatRupees(r.amount)}</span></Row>
        <Row label="Phone Pay">
          {r.qr && !narrow ? (
            <QrPicture src={fileUrl(r.qr.url)} name={payeeName(r)} className="h-16 w-16" />
          ) : (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span className="as-typed break-all text-base tabular-nums">{payeeText(r)}</span>
              {r.upi_id && <CopyButton value={r.upi_id} what={UPI_METHOD_LABELS[r.upi_method]} />}
            </span>
          )}
          {r.saved_upi_number && (
            <span className="mt-0.5 flex items-start gap-1 text-xs font-semibold text-orange-700 dark:text-orange-400">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden /> Different From Saved Number: {spacedMobile(r.saved_upi_number)}
            </span>
          )}
        </Row>
        {bank && (bank.account_number || account) && (
          <Row label="Bank Details">
            {bank.account_number && (
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                {bank.account_number} <CopyButton value={bank.account_number} what="Account number" />
              </span>
            )}
            {account && <span className="as-typed block text-xs font-normal text-muted-foreground">{account}</span>}
          </Row>
        )}
        <Row label="Remarks">{r.remarks ? <LongText text={r.remarks} /> : "—"}</Row>
      </dl>
      <dl className={narrow ? "max-lg:mt-2 max-lg:border-t max-lg:pt-2 lg:border-l lg:pl-6" : "max-sm:mt-2 max-sm:border-t max-sm:pt-2 sm:border-l sm:pl-6"}>
        <Row label="Client"><ClientName name={r.order.client_name} /></Row>
        <Row label="Requested By">{r.requester.name}<span className="font-normal text-muted-foreground"> · {roleLabel(r.requester.role)}{r.requester.phone ? ` · ${r.requester.phone}` : ""}</span></Row>
        <Row label="Requested On">{formatWhen(r.created_at)}</Row>
        <Row label="Already Paid">{formatRupees(r.paid_amount ?? 0)}</Row>
        {left != null && <Row label="Left To Pay">{formatRupees(left)}</Row>}
        {money && (
          <>
            <Row label="Order Value">
              {formatRupees(money.order_value)}
              {money.no_limit && <span className="ml-2 rounded-full bg-blue-500/10 px-2 py-0.5 text-xs text-blue-700 dark:text-blue-300">No Limit</span>}
            </Row>
            <Row label="On This Order">{formatRupees(money.requested)} asked ({money.requests}) · {formatRupees(money.paid)} paid</Row>
          </>
        )}
        <Row label="Bill"><span className={cn(r.bill_missing && "text-orange-700 dark:text-orange-400")}>{billText(r)}</span></Row>
        {r.bank && <Row label="Paid From">{r.bank.short_name}</Row>}
        {/* The first approval, which is not always by who pays (owner, 2027-01-02). */}
        {(r.admin_approved_by ?? r.approved_by) && <Row label="Approved By">{(r.admin_approved_by ?? r.approved_by)!.name}</Row>}
        {r.paid_at && <Row label="Paid By">{r.payer?.name ?? "—"}<span className="font-normal text-muted-foreground"> · {formatWhen(r.paid_at)}{r.payment_reference ? <> · ref <span className="as-typed">{r.payment_reference}</span></> : ""}</span></Row>}
      </dl>
    </div>
  );
}
