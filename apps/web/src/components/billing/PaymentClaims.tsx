import { BranchTag } from "@/components/orders/BranchTag";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Camera, CheckCircle2, ExternalLink, IndianRupee, Loader2, Pencil, Plus, Send, X } from "lucide-react";
import { toast } from "sonner";
import { PAYMENT_METHODS, type PaymentMethod } from "@/api/accounts";
import {
  approveClaim,
  cancelClaim,
  claimPhotoUrl,
  createClaim,
  editClaim,
  fetchClaims,
  fetchOrderClaims,
  rejectClaim,
  type ClaimKind,
  type ClaimRow,
  type ClaimStatus,
  type ClaimView,
  type OrderClaims,
  type PaymentClaim,
} from "@/api/paymentClaims";
import { SENT_BACK, AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { receiptNote, ReceiptTick } from "@/components/billing/ReceiptTick";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";

/**
 * Money the CSM says the client paid (owner, 2026-12-29): an advance, a part payment or the payment
 * of one bill, with a photo and remarks. It changes no figure until Accounts or the Admin approves it.
 */

const KIND: Record<ClaimKind, string> = { ADVANCE: "Advance", PARTIAL: "Part payment", BILL: "Payment of one bill" };
const STATUS: Record<ClaimStatus, { label: string; cls: string }> = {
  PENDING: { label: "Waiting for Accounts", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  APPROVED: { label: "Approved", cls: "border-success/30 bg-success/10 text-success" },
  REJECTED: { label: "Rejected", cls: "border-destructive/30 bg-destructive/10 text-destructive" },
  CANCELLED: { label: "Cancelled", cls: "border-muted bg-muted text-muted-foreground" },
};
const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");
const what = (c: PaymentClaim) => (c.kind === "BILL" && c.invoice ? `Bill ${c.invoice.invoice_no}` : KIND[c.kind]);
const Status = ({ status, back }: { status: ClaimStatus; back?: boolean }) => (
  <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", back ? SENT_BACK.cls : STATUS[status].cls)}>{back ? SENT_BACK.label : STATUS[status].label}</span>
);
const refresh = (qc: QueryClient) => {
  for (const key of ["order-claims", "payment-claims", "order", "orders", "order-payments", "payment-orders", "billing-bills", "billing-to-bill", "accountant-dashboard"])
    qc.invalidateQueries({ queryKey: [key] });
};

/* ------------------------------------------------------------------ on the order */

/** The order's claims: the CSM adds, edits and cancels theirs; Accounts and the Admin check them. */
export function OrderPaymentClaims({ orderId, orderNo }: { orderId: number; orderNo: string }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["order-claims", orderId], queryFn: () => fetchOrderClaims(orderId) });
  const [form, setForm] = useState<PaymentClaim | "new" | null>(null);
  const [checking, setChecking] = useState<number | null>(null);
  const cancel = useMutation({
    mutationFn: cancelClaim,
    onSuccess: () => toast.success("Payment cancelled"),
    onError: (err) => toast.error("Not cancelled", { description: friendlyError(err) }),
    onSettled: () => refresh(qc),
  });
  if (!data || (!data.claims.length && !data.can_add)) return null;
  const open = data.claims.find((c) => c.id === checking);
  return (
    <section className="surface-panel p-3 sm:p-4" aria-labelledby={`claims-${orderId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id={`claims-${orderId}`} className="text-sm font-semibold">Client payments entered by the CSM</h2>
          <p className="text-xs text-muted-foreground">Counted only once Accounts approves. {inr(data.short)} is left to receive.</p>
        </div>
        {data.can_add && (
          <Button size="sm" onClick={() => setForm("new")}>
            <Plus aria-hidden /> Add client payment
          </Button>
        )}
      </div>
      {data.claims.length > 0 && (
        <ul className="mt-3 divide-y border-t text-sm">
          {data.claims.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start gap-x-6 gap-y-1.5 py-2.5">
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold tabular-nums">{inr(c.amount)}</span>
                  <span className="text-muted-foreground">{what(c)}</span>
                  <Status status={c.status} back={c.sent_back} />
                </div>
                <p className="text-xs text-muted-foreground">
                  Paid {day(c.paid_on)}
                  {c.method && ` · ${c.method}`}
                  {c.reference && <> · <span className="as-typed">{c.reference}</span></>}
                  {c.submitter && ` · ${c.submitter.name}`}
                </p>
                <p className="as-typed break-words text-xs">{c.remarks}</p>
                {c.decider && (
                  <p className={cn("text-xs", c.status === "REJECTED" ? "text-destructive" : "text-muted-foreground")}>
                    {(c.sent_back ? SENT_BACK : STATUS[c.status]).label} by {c.decider.name}, {day(c.decided_at)}{c.decision_note ? `: ${c.decision_note}` : ""}
                  </p>
                )}
              </div>
              <div data-actions="" className="flex flex-wrap items-center gap-2">
                {c.can_decide && <Button size="sm" onClick={() => setChecking(c.id)}>Check</Button>}
                {c.can_edit && (
                  <Button size="sm" variant="outline" onClick={() => setForm(c)}>
                    <Pencil aria-hidden /> {c.status === "REJECTED" ? "Correct and send again" : "Edit"}
                  </Button>
                )}
                {c.can_edit && c.status === "PENDING" && (
                  <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => askConfirm(`Cancel this payment of ${inr(c.amount)}?`) && cancel.mutate(c.id)}>
                    Cancel
                  </Button>
                )}
                <PhotoLink claim={c} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {form && <ClaimForm key={form === "new" ? "new" : form.id} orderId={orderId} orderNo={orderNo} data={data} claim={form === "new" ? null : form} onClose={() => setForm(null)} />}
      {open && <CheckClaim key={`${open.id}-${open.updated_at}`} claim={open} orderNo={orderNo} received={data.received} short={data.short} receiptTo={data.receipt_to} onClose={() => setChecking(null)} />}
    </section>
  );
}

const PhotoLink = ({ claim }: { claim: PaymentClaim }) => (
  <Button asChild size="sm" variant="ghost">
    <a href={claimPhotoUrl(claim)} target="_blank" rel="noreferrer">
      <ExternalLink aria-hidden /> Photo
    </a>
  </Button>
);

/** One sent back is corrected in place, so it is the same claim on the same form. */
export function ClaimAgain({ back, onClose }: { back: Again<"payment_claim">; onClose: () => void }) {
  const { data, error, refetch } = useQuery({ queryKey: ["order-claims", back.ask.order_id], queryFn: () => fetchOrderClaims(back.ask.order_id) });
  const claim = data?.claims.find((c) => c.id === back.ask.claim_id);
  if (data && claim?.can_edit) return <ClaimForm orderId={back.ask.order_id} orderNo={back.title} data={data} claim={claim} back={back} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Correct the client payment</DialogTitle>
          <DialogDescription>{back.title}</DialogDescription>
        </DialogHeader>
        {error ? <ErrorState error={error} onRetry={() => refetch()} /> : data ? <p className="text-sm">This payment can no longer be changed. Choose No Longer Needed.</p> : <LoadingState />}
      </DialogContent>
    </Dialog>
  );
}

function ClaimForm({ orderId, orderNo, data, claim, back, onClose }: { orderId: number; orderNo: string; data: OrderClaims; claim: PaymentClaim | null; back?: Again<"payment_claim">; onClose: () => void }) {
  const qc = useQueryClient();
  const today = format(new Date(), "yyyy-MM-dd");
  const [kind, setKind] = useState<ClaimKind>(claim?.kind ?? (data.bills.length ? "PARTIAL" : "ADVANCE"));
  const [bill, setBill] = useState(claim?.invoice_id ? String(claim.invoice_id) : "");
  const [amount, setAmount] = useState(claim ? String(claim.amount) : "");
  const [paidOn, setPaidOn] = useState(claim ? format(new Date(claim.paid_on), "yyyy-MM-dd") : today);
  const [method, setMethod] = useState<PaymentMethod | "">(claim?.method ?? "");
  const [reference, setReference] = useState(claim?.reference ?? "");
  const [remarks, setRemarks] = useState(claim?.remarks ?? "");
  const [photo, setPhoto] = useState<File | null>(null);
  const preview = useMemo(() => (photo ? URL.createObjectURL(photo) : null), [photo]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const bills = data.bills.filter((b) => b.due > 0 || String(b.id) === bill);
  const due = kind === "BILL" ? data.bills.find((b) => String(b.id) === bill)?.due : undefined;
  const most = Math.min(data.short, due ?? data.short);
  const over = Number(amount) > most + 0.005;
  const ready = Number(amount) > 0 && !over && remarks.trim().length >= 3 && (!!photo || !!claim) && (kind !== "BILL" || !!bill);

  const save = useMutation({
    mutationFn: () => {
      const input = { kind, invoice_id: kind === "BILL" ? Number(bill) : null, amount: Number(amount), paid_on: paidOn, method: method || null, reference: reference.trim(), remarks: remarks.trim() };
      return claim ? editClaim(claim.id, input, photo) : createClaim(orderId, input, photo!);
    },
    onSuccess: () => {
      toast.success(claim?.status === "PENDING" ? "Payment changed" : "Sent to Accounts", { description: "It counts once Accounts approves it." });
      onClose();
    },
    onError: (err) => toast.error("Not sent", { description: friendlyError(err) }),
    onSettled: () => refresh(qc),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !save.isPending) save.mutate();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{claim ? "Correct the client payment" : "Add a client payment"}</DialogTitle>
          <DialogDescription>{orderNo}: {inr(data.short)} is left to receive. Accounts checks the photo before it is counted.</DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} />}
        {!back && claim?.status === "REJECTED" && claim.decision_note && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{claim.sent_back ? "Sent back" : "Rejected"}: <span className="as-typed">{claim.decision_note}</span></p>}
        <form onSubmit={submit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1 text-xs font-medium">
              <span id="claim-kind">Payment for</span>
              <Select value={kind} onValueChange={(v) => setKind(v as ClaimKind)}>
                <SelectTrigger aria-labelledby="claim-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ADVANCE">{KIND.ADVANCE}</SelectItem>
                  <SelectItem value="PARTIAL">{KIND.PARTIAL}</SelectItem>
                  <SelectItem value="BILL" disabled={!bills.length}>{KIND.BILL}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {kind === "BILL" && (
              <div className="space-y-1 text-xs font-medium">
                <span id="claim-bill">Bill</span>
                <Select value={bill} onValueChange={(v) => { setBill(v); if (!amount) setAmount(String(Math.min(data.short, data.bills.find((b) => String(b.id) === v)?.due ?? 0) || "")); }}>
                  <SelectTrigger aria-labelledby="claim-bill"><SelectValue placeholder="Choose a bill" /></SelectTrigger>
                  <SelectContent>
                    {bills.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.invoice_no} ({inr(b.due)} due)</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <label className="space-y-1 text-xs font-medium">
              Amount (₹)
              <Input type="number" inputMode="decimal" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required aria-invalid={over} />
            </label>
            <label className="space-y-1 text-xs font-medium">
              Payment date
              <Input type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required />
            </label>
            <div className="space-y-1 text-xs font-medium">
              <span id="claim-method">Paid by (optional)</span>
              <Select value={method} onValueChange={(v) => setMethod(v as PaymentMethod)}>
                <SelectTrigger aria-labelledby="claim-method"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{PAYMENT_METHODS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <label className="space-y-1 text-xs font-medium">
              Reference (optional)
              <Input maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UTR, cheque number…" />
            </label>
          </div>
          {over && <p role="alert" className="text-xs text-destructive">Only {inr(most)} is left to receive{kind === "BILL" ? " on this bill" : ""}.</p>}
          <label className="block space-y-1 text-xs font-medium">
            Remarks
            <Textarea rows={2} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} required placeholder="Who paid, and for what" />
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-sm hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring">
            <Camera className="h-4 w-4 shrink-0 text-primary" aria-hidden />
            <span className="as-typed min-w-0 flex-1 truncate">{photo?.name ?? claim?.photo_name ?? "Add A Photo Of The Payment (Needed)"}</span>
            {claim && !photo && <span className="text-xs text-muted-foreground">Change</span>}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
              className="sr-only"
              aria-label="Photo of the payment"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) setPhoto(f); }}
            />
          </label>
          {preview && <img src={preview} alt="The photo picked" className="max-h-48 rounded-lg border object-contain" onError={(e) => { e.currentTarget.hidden = true; }} />}
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} {claim?.status === "PENDING" ? "Save" : "Send to Accounts"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The photo and remarks beside what the order still owes, then the decision. */
function CheckClaim({ claim: c, orderNo, client, received, short, receiptTo, onClose }: { claim: PaymentClaim; orderNo: string; client?: string; received: number; short: number; receiptTo: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [answering, setAnswering] = useState<Answer | null>(null);
  const [noPreview, setNoPreview] = useState(false);
  const [receipt, setReceipt] = useState(true);
  const asked = receipt && !!receiptTo;
  const decide = useMutation({
    mutationFn: async (no?: string) => {
      if (!no) return (await approveClaim(c, asked)).receipt_sent;
      await rejectClaim(c, no, answering === "back");
      return null;
    },
    onSuccess: (sent, no) => {
      if (!no) toast.success(`${inr(c.amount)} recorded on ${orderNo}`, { description: receiptNote(asked, sent) });
      else toast.success(answered(answering!, c.submitter?.name));
      onClose();
    },
    onError: (err) => toast.error("Not saved", { description: friendlyError(err) }),
    onSettled: () => refresh(qc),
  });
  const facts: [string, string | null][] = [
    ["For", what(c)],
    ["Paid on", day(c.paid_on)],
    ["Paid by", c.method],
    ["Reference", c.reference],
    ["Entered by", c.submitter ? `${c.submitter.name}, ${day(c.created_at)}` : null],
    ["Received so far", inr(received)],
    ["Left to receive", inr(short)],
  ];
  const busy = decide.isPending;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{inr(c.amount)} on {orderNo}</DialogTitle>
          <DialogDescription>{client ? <ClientName name={client} /> : "Check the photo and the remarks, then decide."}</DialogDescription>
        </DialogHeader>
        <a href={claimPhotoUrl(c)} target="_blank" rel="noreferrer" className="block rounded-lg border bg-muted/30 p-2 text-center text-xs text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {!noPreview && <img src={claimPhotoUrl(c)} alt="Photo of the payment" className="mx-auto max-h-72 object-contain" onError={() => setNoPreview(true)} />}
          Open the photo
        </a>
        <p className="as-typed break-words rounded-lg bg-muted/50 px-3 py-2 text-sm">{c.remarks}</p>
        <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-y-1 text-sm">
          {facts.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className={cn("break-words font-medium", k === "Reference" && "as-typed")}>{v}</dd>
            </div>
          ))}
        </dl>
        {c.can_decide && c.amount > short + 0.005 && <p role="alert" className="text-xs text-destructive">This is more than is left to receive, so it cannot be approved.</p>}
        {!c.can_decide ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Status status={c.status} back={c.sent_back} />
            {c.decider && <span className="text-muted-foreground">{c.decider.name}, {day(c.decided_at)}{c.decision_note ? `: ${c.decision_note}` : ""}</span>}
          </div>
        ) : (
          <>
          <ReceiptTick to={receiptTo} checked={receipt} onChange={setReceipt} />
          <DialogFooter data-actions="" className="gap-2 sm:space-x-0">
            <Button variant="outline" disabled={busy} onClick={() => setAnswering("reject")}><X aria-hidden /> Reject</Button>
            <SendBackButton disabled={busy} onClick={() => setAnswering("back")} />
            <Button disabled={busy || c.amount > short + 0.005} onClick={() => decide.mutate(undefined)}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCircle2 aria-hidden />} Approve and record
            </Button>
          </DialogFooter>
          </>
        )}
        {answering && <AnswerDialog how={answering} what="this payment" who={c.submitter?.name} busy={busy} onSend={(note) => decide.mutate(note)} onClose={() => setAnswering(null)} />}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ the accountant's list */

export const claimsQuery = (view: ClaimView) => ({ queryKey: ["payment-claims", view], queryFn: () => fetchClaims(view) });
const TH = "whitespace-nowrap px-4 py-2.5 font-medium text-muted-foreground";

/** Payment Update > Entered by CSMs: what waits for Accounts, and what was decided. */
export function PaymentClaimsTable() {
  const [view, setView] = useState<ClaimView>("waiting");
  const [openId, setOpenId] = useState<number | null>(null);
  const { data, isLoading, error, refetch } = useQuery(claimsQuery(view));
  const t = useTableTools(
    data?.claims,
    {
      Order: (r) => r.order.order_no,
      Client: (r) => r.order.client_name,
      CSM: (r) => r.submitter?.name ?? r.order.csm_name,
      For: (r) => KIND[r.kind],
      "Paid on": { date: (r) => r.paid_on },
      Amount: { number: (r) => r.amount, unit: "₹" },
      "Left to receive": { number: (r) => r.order.short, unit: "₹" },
      Entered: { date: (r) => r.created_at },
      Status: (r) => (r.sent_back ? SENT_BACK : STATUS[r.status]).label,
    },
    { more: (r) => `${r.reference ?? ""} ${r.remarks} ${r.invoice?.invoice_no ?? ""} ${r.amount}`, placeholder: "Search order, client, CSM or reference" },
  );
  const open: ClaimRow | undefined = data?.claims.find((r) => r.id === openId);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ViewTabs
          label="Payments entered by CSMs"
          views={[{ key: "waiting", label: "Waiting" }, { key: "done", label: "Decided" }]}
          value={view}
          counts={{ waiting: data?.waiting }}
          onChange={setView}
        />
        {t.bar}
      </div>
      {isLoading ? (
        <LoadingState label="Loading payments…" />
      ) : !data ? (
        <ErrorState title="Couldn't load the payments" error={error} onRetry={() => refetch()} />
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <ScrollTable label="Payments entered by CSMs">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-blue-500/5">
                  <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} / CSM{t.filter("CSM")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>Client{t.filter("Client")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>For{t.filter("For")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Amount{t.filter("Amount")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Left to receive{t.filter("Left to receive")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Paid on{t.filter("Paid on")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Entered{t.filter("Entered")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>{view === "done" ? <>Status{t.filter("Status")}</> : <span className="sr-only">Action</span>}</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-sm text-muted-foreground">
                      {t.narrowed ? "Nothing matches." : view === "done" ? "Nothing decided yet." : "No payment is waiting to be checked."}
                    </td>
                  </tr>
                )}
                {t.rows.map((r) => (
                  <tr key={r.id} data-focus={r.id} {...rowOpen(() => setOpenId(r.id))} className={cn(ROW_CLASS, "border-b transition-colors last:border-0 hover:bg-blue-500/5")}>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <button type="button" onClick={() => setOpenId(r.id)} className="font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{r.order.order_no}<BranchTag of={r.order} /></button>
                      <div className="text-[11px] text-muted-foreground">{r.submitter?.name ?? r.order.csm_name}</div>
                    </td>
                    <td className="px-4 py-2.5 text-xs"><ClientName name={r.order.client_name} /></td>
                    <td className="px-4 py-2.5 text-xs">
                      {what(r)}
                      <span className="as-typed block max-w-64 truncate text-muted-foreground" title={r.remarks}>{r.remarks}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{inr(r.amount)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{inr(r.order.short)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs">{day(r.paid_on)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs">{day(r.created_at)}</td>
                    <td className="px-4 py-2.5 text-right">
                      {view === "done" ? <Status status={r.status} back={r.sent_back} /> : <Button size="sm" onClick={() => setOpenId(r.id)}><IndianRupee aria-hidden /> Check</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </div>
      )}
      {open && <CheckClaim key={`${open.id}-${open.updated_at}`} claim={open} orderNo={open.order.order_no} client={open.order.client_name} received={open.order.received} short={open.order.short} receiptTo={open.order.receipt_to} onClose={() => setOpenId(null)} />}
    </div>
  );
}
