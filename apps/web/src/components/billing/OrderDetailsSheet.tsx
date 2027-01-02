import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { PanelRightOpen } from "lucide-react";
import type { Order, OrderItem, OrderStore } from "@sb-oms/shared-types";
import { fetchOrder } from "@/api/orders";
import { BillNumber } from "@/components/billing/BillNumber";
import { OrderPapers } from "@/components/billing/BillPapers";
import { ClientName } from "@/components/common/ClientName";
import { Size } from "@/components/common/Size";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { lineBillable, remarkLabel } from "@/lib/constants";
import { inr } from "@/lib/format";
import { invoiceTotal, storeRef } from "@/lib/stores";

/**
 * The whole order beside the bill being made (owner, 2026-12-29): stores, lines, sizes, rates, POs
 * and the papers sent. It opens over the form, which keeps what was typed.
 */
export function OrderDetailsButton({ orderId }: { orderId: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setOpen(true)}>
        <PanelRightOpen aria-hidden /> View Order Details
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="w-full overflow-y-auto p-4 sm:max-w-3xl sm:p-5">{open && <Body orderId={orderId} />}</SheetContent>
      </Sheet>
    </>
  );
}

const TH = "whitespace-nowrap px-2 py-1.5 font-medium text-muted-foreground";
const NUM = "whitespace-nowrap px-2 py-1.5 text-right tabular-nums";
/** Read as sent: a line made again carries these since 2026-12-29. */
type Line = OrderItem & { redo_state?: string | null; redo_kind?: string | null; is_transport?: boolean; transport_km?: number | string | null };
const REDO: Record<string, string> = { REPRINT: "Reprint", URGENT_REPRINT: "Urgent reprint", WARRANTY: "Under warranty" };

function Body({ orderId }: { orderId: number }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["order", String(orderId)], queryFn: () => fetchOrder(orderId) });
  const order = data?.order;
  return (
    <>
      <SheetHeader>
        <SheetTitle>{order ? `Order ${order.order_no}` : "Order"}</SheetTitle>
        <SheetDescription asChild>
          <div>
            {order ? (
              <>
                <ClientName name={order.client_name} person={order.cash_name} />
                {order.creator_name && <> · {order.creator_name}</>}
                {order.date && <> · {format(new Date(order.date), "dd MMM yyyy")}</>}
              </>
            ) : (
              "Stores, lines, rates and papers."
            )}
          </div>
        </SheetDescription>
      </SheetHeader>
      {isLoading ? (
        <LoadingState label="Loading the order…" />
      ) : !order ? (
        <ErrorState title="Couldn't load the order" error={error} onRetry={() => refetch()} />
      ) : (
        <div className="mt-4"><OrderFacts order={order} /></div>
      )}
    </>
  );
}

/** What the order holds. `billId`: shown inside that bill, which is then not a link to itself. */
export function OrderFacts({ order, billId }: { order: Order; billId?: number }) {
  const adjustments = (order.adjustments ?? []).filter((a) => a.status === "Approved");
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Fact label="Order value" value={inr(Number(order.total_amount ?? 0))} />
        <Fact label="Stores" value={String(order.stores?.length ?? 0)} />
        <Fact label="Lines" value={String(order.items.length)} />
        <Fact label="Order PO" value={order.po_number || "–"} typed />
      </dl>
      {order.order_remark && <p className="rounded-lg bg-muted/50 px-3 py-2">{order.order_remark}</p>}
      {(order.stores ?? []).map((s) => (
        <StoreLines key={s.id} store={s} />
      ))}
      {adjustments.length > 0 && (
        <section>
          <h3 className="mb-1 text-xs font-semibold">Extra and less amounts</h3>
          <ul className="divide-y rounded-lg border">
            {adjustments.map((a) => (
              <li key={a.id} className="flex justify-between gap-3 px-3 py-2">
                <span className="min-w-0 break-words">{a.reason}</span>
                <span className="shrink-0 font-medium tabular-nums">{a.type === "LessAmount" ? "−" : "+"}{inr(Math.abs(Number(a.amount)))}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(order.invoices ?? []).length > 0 && (
        <section>
          <h3 className="mb-1 text-xs font-semibold">Bills made so far</h3>
          <ul className="divide-y rounded-lg border">
            {order.invoices!.map((i) => (
              <li key={i.id} className="flex justify-between gap-3 px-3 py-2">
                {i.id === billId ? <span className="as-typed">{i.invoice_no} <span className="text-muted-foreground">(this bill)</span></span> : <BillNumber orderId={order.id} invoiceId={i.id} no={i.invoice_no} />}
                <span className="tabular-nums">{inr(Number(i.bill_amount))} + {inr(Number(i.tax_amount ?? 0))} tax = {inr(invoiceTotal(i))}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <OrderPapers orderId={order.id} readOnly of={order} />
    </div>
  );
}

function Fact({ label, value, typed }: { label: string; value: string; typed?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/30 px-3 py-2">
      <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={typed ? "as-typed break-words font-semibold" : "font-semibold"}>{value}</dd>
    </div>
  );
}

function StoreLines({ store }: { store: OrderStore }) {
  const lines = (store.items ?? []) as Line[];
  return (
    <section className="rounded-lg border" aria-label={store.store_name}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b bg-muted/30 px-3 py-2">
        <div className="min-w-0">
          <h3 className="font-semibold">{storeRef(store)}</h3>
          <p className="text-xs text-muted-foreground">
            <NameText>{store.location}</NameText>
            {store.po_number && <> · PO <span className="as-typed">{store.po_number}</span></>}
          </p>
        </div>
        <div className="text-right text-xs">
          <div className="font-semibold tabular-nums">{inr(Number(store.total_amount ?? 0))}</div>
          <div className={store.installed_at ? "text-success" : "text-muted-foreground"}>{store.installed_at ? `Installed ${format(new Date(store.installed_at), "dd MMM yyyy")}` : "Not installed yet"}</div>
        </div>
      </header>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Lines of ${store.store_name}`}>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b">
              <th scope="col" className={`${TH} text-left`}>Line item</th>
              <th scope="col" className={`${TH} text-left`}>Size (in)</th>
              <th scope="col" className={`${TH} text-right`}>Qty</th>
              <th scope="col" className={`${TH} text-right`}>Sq ft</th>
              <th scope="col" className={`${TH} text-right`}>Rate</th>
              <th scope="col" className={`${TH} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((i, n) => (
              <tr key={i.id ?? n} className="border-b align-top last:border-0">
                <td className="min-w-36 px-2 py-1.5">
                  <span className="font-medium"><NameText>{i.media}</NameText></span>
                  {i.po_number && <span className="block text-muted-foreground">PO <span className="as-typed">{i.po_number}</span></span>}
                  {i.remarks && <span className="block text-amber-700 dark:text-amber-400">{remarkLabel(i.remarks)}{i.remarks_confirmed ? "" : ", waiting for approval"}</span>}
                  {i.redo_state && i.redo_state !== "APPROVED" && (
                    <span className="block text-amber-700 dark:text-amber-400">{REDO[i.redo_kind ?? ""] ?? "Made again"}: {i.redo_state === "PENDING" ? "waiting for approval" : "rejected"}, not billed</span>
                  )}
                </td>
                <td className="px-2 py-1.5">{i.is_transport ? `${Number(i.transport_km ?? 0)} km` : <Size w={i.width_inches} h={i.height_inches} />}</td>
                <td className={NUM}>{i.is_transport ? "–" : i.qty}</td>
                <td className={NUM}>{i.is_transport || i.per_piece ? "–" : Number(i.total_sft)}</td>
                <td className={NUM}>
                  {inr(Number(i.rate ?? 0))}
                  <span className="block text-muted-foreground">{i.is_transport ? "per km" : i.per_piece ? "per piece" : "per sq ft"}</span>
                </td>
                <td className={`${NUM} font-medium`}>{inr(i.remarks_confirmed ? lineBillable(Number(i.amount) || 0, i.remarks, i.adjustment_amount) : Number(i.amount ?? 0))}</td>
              </tr>
            ))}
            {lines.length === 0 && (
              <tr><td colSpan={6} className="p-3 text-center text-muted-foreground">No lines yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
