import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { FileMinus2 } from "lucide-react";
import { fetchOrderCredits } from "@/api/creditNotes";
import { fetchOrder } from "@/api/orders";
import { ClientName } from "@/components/common/ClientName";
import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PapersLine } from "./BillPaperMarks";
import { BillFileButton, EmailBillButton } from "./BillRequests";
import { BillTags } from "./BillTags";
import { CreditNoteDialog, CreditStatusTag } from "./CreditNotes";
import { CreditNoteForm } from "./CreditNoteForm";
import { OrderFacts } from "./OrderDetailsSheet";

const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");
const H = "mb-1.5 text-sm font-semibold";

/**
 * One bill, opened from its number anywhere (owner, 2027-01-02): what it is for, its line items and
 * credit notes, the form for a new credit note, and the order it belongs to.
 */
export function BillSheet({ orderId, invoiceId, onClose }: { orderId: number; invoiceId: number; onClose: () => void }) {
  const credits = useQuery({ queryKey: ["order-credits", orderId], queryFn: () => fetchOrderCredits(orderId) });
  const { data: detail } = useQuery({ queryKey: ["order", String(orderId)], queryFn: () => fetchOrder(orderId) });
  const [noteId, setNoteId] = useState<number | null>(null);
  // A new key empties the form once a credit note is sent, for the next one.
  const [sent, setSent] = useState(0);
  const { data } = credits;
  const bill = data?.bills.find((b) => b.id === invoiceId);
  const note = bill?.notes.find((n) => n.id === noteId);
  const order = detail?.order;
  const invoice = order?.invoices?.find((i) => i.id === invoiceId) as (Parameters<typeof EmailBillButton>[0]["bill"] & Parameters<typeof BillFileButton>[0]["bill"]) | undefined;
  const facts: [string, string | null][] = bill
    ? [
        ["Bill date", day(bill.billing_date)],
        ["Before tax", inr(bill.bill_amount)],
        ["Tax", inr(bill.tax_amount)],
        ["Credit notes", bill.credited > 0 ? `− ${inr(bill.credited)}` : null],
        ["To receive", inr(bill.payable)],
        ["Promo name", bill.promo_name],
        ["Made by", bill.made_by_name],
      ]
    : [];
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto p-4 sm:max-w-3xl sm:p-5">
        <SheetHeader>
          <SheetTitle>Bill {bill && <span className="as-typed">{bill.invoice_no}</span>}</SheetTitle>
          <SheetDescription asChild>
            <div>{data ? <><span className="font-mono">{data.order_no}</span> · <ClientName name={data.client_name} person={data.cash_name} /></> : "The bill, its order and its credit notes."}</div>
          </SheetDescription>
        </SheetHeader>
        {!data ? (
          credits.error ? <ErrorState title="Couldn't load the bill" error={credits.error} onRetry={() => credits.refetch()} /> : <LoadingState label="Loading the bill…" />
        ) : !bill ? (
          <p className="mt-4 text-sm">This bill is no longer on the order.</p>
        ) : (
          <div className="mt-4 grid min-w-0 gap-5 text-sm">
            <div className="grid gap-3">
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {facts.filter(([, v]) => v).map(([k, v]) => (
                  <div key={k} className="min-w-0 rounded-lg bg-muted/30 px-3 py-2">
                    <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{k}</dt>
                    <dd className="break-words font-semibold tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                {!bill.is_cash && <PapersLine of={bill} />}
                {/* The copy is said beside it already, and the order's tag may be about another bill. */}
                {order?.bill_tags && <BillTags of={{ bill_tags: { ...order.bill_tags, copies: [] } }} />}
                {invoice && <span className="flex flex-wrap items-center gap-2 sm:ml-auto"><EmailBillButton bill={invoice} /><BillFileButton bill={invoice} /></span>}
              </div>
              {bill.stores.length > 0 && <p className="text-xs text-muted-foreground">Stores on this bill: <NameText>{bill.stores.map((s) => s.store_name).join(", ")}</NameText></p>}
            </div>

            {bill.lines.length > 0 && (
              <section aria-label="Line items on this bill">
                <h3 className={H}>Line items{bill.stores.length === 0 && <span className="font-normal text-muted-foreground"> · The bill names no store, so these are the order's lines it can cover</span>}</h3>
                <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border" tabIndex={0}>
                  {bill.lines.map((l) => (
                    <li key={l.id} className="flex justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block break-words font-medium"><NameText>{l.media}</NameText></span>
                        <span className="block text-xs text-muted-foreground"><NameText>{l.store}</NameText>, line {l.s_no}{(l.width > 0 || l.height > 0) && <> · <Size w={l.width} h={l.height} /></>}, qty {l.qty}</span>
                      </span>
                      <span className="shrink-0 font-medium tabular-nums">{inr(l.amount)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {bill.notes.length > 0 && (
              <section aria-label="Credit notes on this bill">
                <h3 className={H}>Credit notes</h3>
                <ul className="grid gap-1.5">
                  {bill.notes.map((n) => (
                    <li key={n.id} {...rowOpen(() => setNoteId(n.id))} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 hover:bg-blue-500/5", ROW_CLASS)}>
                      <FileMinus2 className="h-4 w-4 shrink-0 text-orange-600 dark:text-orange-400" aria-hidden />
                      <span className="font-semibold tabular-nums">{inr(n.total)}</span>
                      <span className="as-typed min-w-0 flex-1 basis-40 break-words text-xs text-muted-foreground">{n.issued_at ? `${n.note_no}, ${day(n.issued_on)}. ` : ""}{n.reason}</span>
                      <CreditStatusTag status={n.status} back={n.sent_back} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {bill.can_ask && (
              <section aria-label="New credit note" className="rounded-xl border border-orange-500/30 p-3 sm:p-4">
                <h3 className={cn(H, "mb-3")}>New credit note on this bill</h3>
                {/* Only this bill: another is opened from its own number. */}
                <CreditNoteForm key={sent} credits={{ ...data, bills: [bill] }} billId={bill.id} onDone={() => setSent((n) => n + 1)} />
              </section>
            )}

            {order && (
              <section aria-label="Order details">
                <h3 className={H}>Order {order.order_no}</h3>
                <OrderFacts order={order} billId={bill.id} />
              </section>
            )}
          </div>
        )}
        {note && <CreditNoteDialog key={`${note.id}-${note.status}`} note={note} onClose={() => setNoteId(null)} />}
      </SheetContent>
    </Sheet>
  );
}
