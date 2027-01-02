import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowRightLeft, IndianRupee, Loader2, Mail, Receipt } from "lucide-react";
import { toast } from "sonner";
import {
  fetchOrderPayments,
  moveOrderPayment,
  PAYMENT_METHODS,
  recordOrderPayment,
  type OrderPaymentPicture,
  type PaymentMethod,
} from "@/api/accounts";
import { createFollowUp } from "@/api/orders";
import { OrderPaymentClaims } from "@/components/billing/PaymentClaims";
import { BillNumber } from "@/components/billing/BillNumber";
import { OrderCreditNotes } from "@/components/billing/CreditNotes";
import { receiptNote, ReceiptTick } from "@/components/billing/ReceiptTick";
import { SendEmailDialog } from "@/components/common/SendEmailDialog";
import { CashContactLine } from "@/components/common/CashContact";
import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { OrderNotesButton } from "@/components/orders/OrderNotes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/accountant/payments_/$id")({
  head: () => ({ meta: [{ title: "Payment Update — SBD BMS" }] }),
  component: OrderPayments,
});

const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");
const TH = "px-4 py-2 text-left text-xs font-medium text-muted-foreground";
const TD = "px-4 py-2.5 text-sm";

function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="surface-panel overflow-hidden">
      <header className="border-b px-5 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </header>
      {children}
    </section>
  );
}

/** One order's money: what it is worth, what is billed, and what was received. */
function OrderPayments() {
  const id = Number(Route.useParams().id);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["order-payments", id], queryFn: () => fetchOrderPayments(id) });

  return (
    <>
      <PageHeader
        title={data ? `Payments: ${data.order.order_no}` : "Payment Update"}
        description={data ? <><ClientName name={data.order.client_name} person={data.order.cash_contact?.name} />{data.order.not_billed && !data.order.cash_contact && " (No Bill)"} · {data.order.csm_name}{data.order.cash_contact && <CashContactLine contact={data.order.cash_contact} />}</> : undefined}
        crumbs={[{ label: "Accountant" }, { label: "Payment Update", to: "/accountant/payments" }, { label: data?.order.order_no ?? "Order" }]}
        actions={
          <>
            {data && <OrderNotesButton orderId={id} orderNo={data.order.order_no} />}
            <Button asChild variant="outline" className="rounded-xl">
              <Link to="/accountant/billing/$id" params={{ id: String(id) }}>
                <Receipt className="mr-2 h-4 w-4" aria-hidden /> Order and bills
              </Link>
            </Button>
          </>
        }
      />
      {isLoading ? (
        <LoadingState label="Loading payments…" />
      ) : !data ? (
        <ErrorState title="Couldn't load this order" error={error} onRetry={() => refetch()} />
      ) : (
        <Body key={id} data={data} />
      )}
    </>
  );
}

function Body({ data }: { data: OrderPaymentPicture }) {
  const f = data.figures;
  const closed = data.order.status === "Completed";
  const cards: [string, number, string, string][] = [
    ["Order value", f.value, "text-foreground", `${data.stores.filter((s) => s.installed_at).length} of ${data.stores.length} stores installed`],
    ["Billed", f.billed, "text-blue-600 dark:text-blue-400", `${f.tax > 0 ? `Plus ${inr(f.tax)} tax. ` : ""}${f.left_to_bill > 0 ? `${inr(f.left_to_bill)} left to bill` : "Billed in full"}`],
    ["Received", f.received, "text-success", f.advance > 0 ? `${inr(f.advance)} is advance, not on a bill yet` : "All set against bills"],
    ["Balance to receive", f.short, f.short > 0 ? "text-orange-600 dark:text-orange-400" : "text-success", f.short > 0 ? f.tax > 0 ? "Order value and tax, less received" : "Order value less received" : "Nothing left to receive"],
  ];
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value, cls, hint]) => (
          <div key={label} className="surface-panel p-4">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className={cn("text-xl font-bold tabular-nums", cls)}>{inr(value)}</p>
            <p className="text-[11px] text-muted-foreground">{hint}</p>
          </div>
        ))}
      </div>
      <OrderPaymentClaims orderId={data.order.id} orderNo={data.order.order_no} />
      <OrderCreditNotes orderId={data.order.id} />
      {closed ? (
        <p className="surface-panel p-4 text-sm text-muted-foreground">This order is closed, so no payment can be added.</p>
      ) : f.short < 0.005 ? (
        <p className="surface-panel p-4 text-sm text-success">The order value is received in full.</p>
      ) : (
        <PayForm data={data} />
      )}
      <div className="grid gap-5 xl:grid-cols-2">
        <Payments data={data} />
        <Bills data={data} closed={closed} />
      </div>
      <FollowUps data={data} />
    </div>
  );
}

function PayForm({ data }: { data: OrderPaymentPicture }) {
  const qc = useQueryClient();
  const { short, received, value } = data.figures;
  const today = format(new Date(), "yyyy-MM-dd");
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<PaymentMethod | "">("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState(true);
  const n = Number(amount);
  const kind = !(n > 0) ? null : n > short + 0.005 ? "over" : Math.abs(n - short) < 0.005 ? "full" : data.bills.length === 0 ? "advance" : "part";

  const save = useMutation({
    mutationFn: () => recordOrderPayment(data.order.id, { amount: n, paid_on: paidOn, method: method || null, reference: reference.trim(), note: note.trim(), seen_paid: received, receipt: receipt && !!data.receipt_to }),
    onSuccess: (next) => {
      qc.setQueryData(["order-payments", data.order.id], next);
      for (const key of ["payment-orders", "billing-bills", "billing-to-bill", "accountant-dashboard", "order", "orders"]) qc.invalidateQueries({ queryKey: [key] });
      setAmount("");
      setReference("");
      setNote("");
      toast.success(`${inr(n)} recorded on ${data.order.order_no}`, { description: receiptNote(receipt && !!data.receipt_to, next.receipt_sent) });
    },
    onError: (err) => {
      toast.error("Payment not recorded", { description: friendlyError(err) });
      qc.invalidateQueries({ queryKey: ["order-payments", data.order.id] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kind && kind !== "over" && !save.isPending) save.mutate();
  };

  return (
    <form onSubmit={submit} className="surface-panel space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <IndianRupee className="h-4 w-4 text-primary" aria-hidden /> Record a payment
        </h2>
        <Button type="button" size="sm" variant="outline" onClick={() => setAmount(String(short))}>
          Full balance {inr(short)}
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-xs font-medium">
          Amount received (₹)
          <Input type="number" inputMode="decimal" step="0.01" min="0.01" max={short} value={amount} onChange={(e) => setAmount(e.target.value)} required autoFocus />
        </label>
        <label className="space-y-1 text-xs font-medium">
          Payment date
          <Input type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required />
        </label>
        <div className="space-y-1 text-xs font-medium">
          <span id="pay-method">Paid by (optional)</span>
          <Select value={method} onValueChange={(v) => setMethod(v as PaymentMethod)}>
            <SelectTrigger aria-labelledby="pay-method">
              <SelectValue placeholder="Choose" />
            </SelectTrigger>
            <SelectContent>
              {PAYMENT_METHODS.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="space-y-1 text-xs font-medium">
          Reference (optional)
          <Input maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UTR, cheque number…" />
        </label>
      </div>
      <label className="block space-y-1 text-xs font-medium">
        Note (optional)
        <Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <ReceiptTick to={data.receipt_to} checked={receipt} onChange={setReceipt} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={cn("text-xs", kind === "over" ? "text-destructive" : "text-muted-foreground")} role="status">
          {kind === "over"
            ? `Only ${inr(short)} of the order's ${inr(value)} is left to receive.`
            : kind === "full"
              ? "Full payment: nothing will be left to receive."
              : kind === "advance"
                ? `Advance: no bill is raised yet. It goes to the first bill by itself. ${inr(short - n)} will be left.`
                : kind === "part"
                  ? `Part payment: it goes to the oldest unpaid bill. ${inr(short - n)} will be left.`
                  : "Payments on an order cannot go above its value and the tax on its bills."}
        </p>
        <Button type="submit" disabled={!kind || kind === "over" || save.isPending}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Record payment
        </Button>
      </div>
    </form>
  );
}

function Payments({ data }: { data: OrderPaymentPicture }) {
  const [emailing, setEmailing] = useState<number | null>(null);
  const canEmail = !data.order.not_billed;
  const t = useTableTools(
    data.payments,
    { Date: { date: (p) => p.paid_on }, Amount: { number: (p) => p.amount, unit: "₹" }, Method: (p) => p.method ?? "", "Recorded by": (p) => p.recorded_by ?? "" },
    { more: (p) => `${p.reference ?? ""} ${p.note ?? ""} ${p.amount}`, placeholder: "Search reference, note or amount" },
  );
  return (
    <Panel title="Payments received" note="Kept as recorded. A correction is a line of its own.">
      {data.payments.length === 0 ? (
        <p className="p-6 text-center text-sm text-muted-foreground">No payment yet.</p>
      ) : (
        <div className="overflow-x-auto">
          {data.payments.length > 1 && <div className="border-b p-3">{t.bar}</div>}
          <table className="w-full">
            <thead>
              <tr className="border-b bg-muted/30">
                <th className={TH}>Date{t.filter("Date")}</th>
                <th className={TH}>Details{t.filter("Method")}</th>
                <th className={TH}>Recorded by{t.filter("Recorded by")}</th>
                <th className={cn(TH, "text-right")}>Amount{t.filter("Amount")}</th>
                {canEmail && <th className={TH}><span className="sr-only">Receipt</span></th>}
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && <NoMatch cols={canEmail ? 5 : 4} />}
              {t.rows.map((p) => (
                <tr key={p.id} className="border-b last:border-0">
                  <td className={cn(TD, "whitespace-nowrap")}>{day(p.paid_on)}</td>
                  <td className={cn(TD, "text-muted-foreground")}>{[p.method, p.reference, p.note].filter(Boolean).join(" · ") || "–"}</td>
                  <td className={cn(TD, "text-muted-foreground")}>{p.recorded_by ?? "–"}</td>
                  <td className={cn(TD, "whitespace-nowrap text-right font-semibold tabular-nums", p.amount < 0 && "text-destructive")}>{inr(p.amount)}</td>
                  {canEmail && (
                    <td className={cn(TD, "text-right")}>
                      {p.amount > 0 && (
                        <Button size="sm" variant="ghost" aria-label={`Email the receipt of ${inr(p.amount)}`} onClick={() => setEmailing(p.id)}>
                          <Mail aria-hidden /> Email receipt
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {emailing !== null && <SendEmailDialog about={{ kind: "receipt", id: emailing }} title="Email receipt" onClose={() => setEmailing(null)} />}
    </Panel>
  );
}

function Bills({ data, closed }: { data: OrderPaymentPicture; closed: boolean }) {
  const qc = useQueryClient();
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const t = useTableTools(
    data.bills,
    {
      Date: { date: (b) => b.billing_date },
      Amount: { number: (b) => b.total, unit: "₹" },
      Received: { number: (b) => b.received, unit: "₹" },
      Due: { number: (b) => b.due, unit: "₹" },
    },
    { more: (b) => `${b.invoice_no} ${b.bill_amount} ${b.total}`, placeholder: "Search bill number or amount" },
  );
  const source = data.bills.find((b) => b.id === from);
  const targets = data.bills.filter((b) => b.id !== from && b.due > 0);
  const move = useMutation({
    mutationFn: () => moveOrderPayment(data.order.id, { from_invoice_id: from!, to_invoice_id: Number(to), amount: Number(amount) }),
    onSuccess: (next) => {
      qc.setQueryData(["order-payments", data.order.id], next);
      qc.invalidateQueries({ queryKey: ["billing-bills"] });
      setFrom(null);
      toast.success("Payment moved");
    },
    onError: (err) => toast.error("Could not move it", { description: friendlyError(err) }),
  });
  const canMove = (b: OrderPaymentPicture["bills"][number]) => !closed && b.received > 0 && data.bills.some((o) => o.id !== b.id && o.due > 0);

  return (
    <Panel title="Bills" note="Raised separately. Payments are set against the oldest bill first.">
      {data.bills.length === 0 ? (
        <p className="p-6 text-center text-sm text-muted-foreground">No bill is raised yet. Anything received is held as an advance.</p>
      ) : (
        <div className="overflow-x-auto">
          {data.bills.length > 1 && <div className="border-b p-3">{t.bar}</div>}
          <table className="w-full">
            <thead>
              <tr className="border-b bg-muted/30">
                <th className={TH}>Bill{t.filter("Date")}</th>
                <th className={cn(TH, "text-right")}>Amount{t.filter("Amount")}</th>
                <th className={cn(TH, "text-right")}>Received{t.filter("Received")}</th>
                <th className={cn(TH, "text-right")}>Due{t.filter("Due")}</th>
                <th className={TH}><span className="sr-only">Move</span></th>
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && <NoMatch cols={5} />}
              {t.rows.map((b) => (
                <tr key={b.id} className="border-b last:border-0">
                  <td className={TD}>
                    <BillNumber orderId={data.order.id} invoiceId={b.id} no={b.invoice_no} />
                    <span className="block text-xs text-muted-foreground">{day(b.billing_date)}</span>
                  </td>
                  <td className={cn(TD, "text-right tabular-nums")}>
                    {inr(b.total)}
                    {b.tax_amount > 0 && <span className="block text-xs text-muted-foreground">{inr(b.bill_amount)} + {inr(b.tax_amount)} tax</span>}
                  </td>
                  <td className={cn(TD, "text-right tabular-nums")}>{b.received > 0 ? inr(b.received) : "–"}</td>
                  <td className={cn(TD, "text-right font-semibold tabular-nums", b.due > 0 ? "text-orange-600 dark:text-orange-400" : "text-success")}>{b.due > 0 ? inr(b.due) : "Paid"}</td>
                  <td className={cn(TD, "text-right")}>
                    {canMove(b) && (
                      <Button size="sm" variant="ghost" onClick={() => { setFrom(b.id); setTo(""); setAmount(String(b.received)); }}>
                        <ArrowRightLeft className="mr-1 h-3.5 w-3.5" aria-hidden /> Move
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {source && (
        <form
          onSubmit={(e) => { e.preventDefault(); if (to && Number(amount) > 0) move.mutate(); }}
          className="flex flex-wrap items-end gap-3 border-t bg-muted/20 p-4"
        >
          <label className="space-y-1 text-xs font-medium">
            Move from {source.invoice_no} (₹)
            <Input type="number" step="0.01" min="0.01" max={source.received} value={amount} onChange={(e) => setAmount(e.target.value)} className="w-36" required autoFocus />
          </label>
          <div className="space-y-1 text-xs font-medium">
            <span id="move-to">To bill</span>
            <Select value={to} onValueChange={setTo}>
              <SelectTrigger aria-labelledby="move-to" className="w-52">
                <SelectValue placeholder="Choose a bill" />
              </SelectTrigger>
              <SelectContent>
                {targets.map((b) => (
                  <SelectItem key={b.id} value={String(b.id)}>
                    {b.invoice_no} ({inr(b.due)} due)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={!to || move.isPending}>Move</Button>
          <Button type="button" variant="ghost" onClick={() => setFrom(null)}>Cancel</Button>
        </form>
      )}
    </Panel>
  );
}

function FollowUps({ data }: { data: OrderPaymentPicture }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const add = useMutation({
    mutationFn: () => createFollowUp(data.order.id, note.trim()),
    onSuccess: () => {
      setNote("");
      qc.invalidateQueries({ queryKey: ["order-payments", data.order.id] });
    },
    onError: (err) => toast.error("Note not added", { description: friendlyError(err) }),
  });
  const open = data.figures.fully_billed;
  if (!open && data.follow_ups.length === 0) return null;
  return (
    <Panel title="Payment follow-ups" note="Calls and promises about this payment.">
      <div className="space-y-3 p-5">
        {open && (
          <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) add.mutate(); }} className="flex gap-2">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Add a follow-up note" aria-label="Add a follow-up note" />
            <Button type="submit" disabled={!note.trim() || add.isPending}>Add</Button>
          </form>
        )}
        {data.follow_ups.map((n) => (
          <div key={n.id} className="border-l-2 border-primary/30 pl-3 text-sm">
            <p>{n.note}</p>
            <p className="text-[11px] text-muted-foreground">{n.author?.name ?? "–"} · {format(new Date(n.created_at), "dd MMM yyyy, h:mm a")}</p>
          </div>
        ))}
        {data.follow_ups.length === 0 && <p className="text-xs text-muted-foreground">No follow-up yet.</p>}
      </div>
    </Panel>
  );
}
