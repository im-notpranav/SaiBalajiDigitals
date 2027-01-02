import { NameText } from "@/components/common/NameText";
import { BranchTag } from "@/components/orders/BranchTag";
import { OfOrder } from "@/components/orders/OfOrder";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { useState, type FormEvent, type ReactNode } from "react";
import { BellRing, CheckCircle2, FileText, Loader2, Mail, Paperclip, ReceiptText, Send, X } from "lucide-react";
import { toast } from "sonner";
import {
  cancelBillRequest,
  fetchBillRequests,
  makeBill,
  openBillFile,
  remindCsms,
  requestBill,
  uploadBillFile,
  type BillRequest,
  type BillRequestView,
} from "@/api/accounts";
import { fetchToBill, type ToBillRow } from "@/api/billing";
import { BillNumber } from "@/components/billing/BillNumber";
import { BillTags } from "@/components/billing/BillTags";
import { noPapers, OrderPapers, PickPapers, RequestPapers, sendPapers } from "@/components/billing/BillPapers";
import { BillTaxField, useBillTax } from "@/components/billing/BillTax";
import { OrderDetailsButton } from "@/components/billing/OrderDetailsSheet";
import { ClientName } from "@/components/common/ClientName";
import { SendEmailDialog } from "@/components/common/SendEmailDialog";
import { useTableTools } from "@/components/common/TableTools";
import { AgingBadge, ScrollTable, formatCurrency } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { invoiceTotal } from "@/lib/stores";
import { cn } from "@/lib/utils";

/**
 * Bill requests (owner, 2026-12-24, replacing the flow of 2026-12-22): once one line of an order
 * is installed its CSM asks for the bill, and the accountant makes it with its number, amount and
 * file. An order nobody asked about stays on a list the accountant can remind the CSM from.
 */

const TH = "px-4 py-2.5 font-medium text-muted-foreground";
const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");
/** As long as the server takes. */
export const PROMO_MAX = 150;
const isOpen = (r: BillRequest) => r.status !== "CONFIRMED" && r.status !== "CANCELLED";
const STATUS: Record<BillRequest["status"], { label: string; cls: string }> = {
  REQUESTED: { label: "Requested", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  // Left from the flow before 2026-12-24; both are the accountant's to bill.
  RETURNED: { label: "Requested", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  SUBMITTED: { label: "Requested", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  CONFIRMED: { label: "Billed", cls: "border-success/30 bg-success/10 text-success" },
  CANCELLED: { label: "Not billed", cls: "border-muted bg-muted text-muted-foreground" },
};
const refresh = (qc: QueryClient) => {
  for (const key of ["bill-requests", "order-papers", "billing-to-bill", "billing-bills", "accountant-dashboard", "orders", "order", "order-payments", "payment-orders"])
    qc.invalidateQueries({ queryKey: [key] });
};

/** "All" once every line is in, else how many of them. */
export function InstalledLines({ done, of }: { done: number; of: number }) {
  return done >= of && of > 0 ? <span className="text-success">All installed</span> : <span className="text-info">{done} of {of} lines</span>;
}

export const useBillRequests = (view: BillRequestView, enabled = true) =>
  useQuery({ queryKey: ["bill-requests", view], queryFn: () => fetchBillRequests(view), enabled });
export const toBillQuery = { queryKey: ["billing-to-bill"], queryFn: fetchToBill };

/** Reminds CSMs to ask for their bills, one note each, and says what was left out and why. */
export function useRemindCsms(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderIds?: number[]) => remindCsms(orderIds),
    onSuccess: (res) => {
      const why = [
        res.skipped_recent ? `${res.skipped_recent} reminded in the last hour` : "",
        res.already_requested ? `${res.already_requested} requested already` : "",
        res.no_csm.length ? `No active CSM: ${res.no_csm.join(", ")}` : "",
      ].filter(Boolean).join(". ") || undefined;
      if (!res.reminded) toast.info("No reminder sent", { description: why ?? "Every bill is requested." });
      else toast.success(`Reminded ${res.csms} ${res.csms === 1 ? "CSM" : "CSMs"} about ${res.reminded} ${res.reminded === 1 ? "order" : "orders"}`, { description: why });
      refresh(qc);
      onDone?.();
    },
    onError: (err) => toast.error("Could not send the reminder", { description: friendlyError(err) }),
  });
}

/* ------------------------------------------------------------------ the CSM asks */

export function RequestBillDialog({ order, amount, onClose }: { order: { id: number; order_no: string }; amount: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [papers, setPapers] = useState(noPapers);
  const ask = useMutation({
    mutationFn: async () => {
      const { id } = await requestBill(order.id, note.trim() || null);
      return sendPapers(id, papers);
    },
    onSuccess: (failed) => {
      toast.success(`Bill requested for ${order.order_no}`, { description: "Accounts has been told." });
      if (failed.length) toast.error("Some papers were not attached. Add them on the order", { description: failed.join(" "), duration: 15_000 });
      refresh(qc);
      onClose();
    },
    onError: (err) => toast.error("Not requested", { description: friendlyError(err) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !ask.isPending && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Request the bill of {order.order_no}</DialogTitle>
          <DialogDescription>Accounts makes the bill for what is installed so far: {formatCurrency(amount)}. When more is installed, you can ask again.</DialogDescription>
        </DialogHeader>
        <label className="space-y-1 text-xs font-medium">
          Note for Accounts <span className="font-normal text-muted-foreground">(Optional)</span>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
        </label>
        <PickPapers value={papers} onChange={setPapers} busy={ask.isPending} />
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" disabled={ask.isPending} onClick={onClose}>Cancel</Button>
          <Button disabled={ask.isPending} onClick={() => ask.mutate()}>
            {ask.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} Request Bill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface OrderBillState {
  id: number;
  order_no: string;
  client_name?: string | null;
  cash_name?: string | null;
  bill_request?: { id: number; created_at: string; asker: { name: string } | null } | null;
  bill_ask?: { blocker: string | null; amount: number; sent_back: string | null; client_asked_at?: string | null; client_note?: string | null } | null;
  stores?: { store_name: string; invoice_id?: number | null }[];
  invoices?: { id: number; invoice_no: string | null; bill_amount: number | string | null; tax_amount?: number | string | null; amount_received?: number | string | null; billing_date: string | null; promo_name?: string | null; made_by_name?: string | null; billRequest?: { id: number; file_name: string | null } | null }[];
}

/** The file attached to a bill, opened in a new tab, or a note that it has none. */
export function BillFileButton({ bill }: { bill: { invoice_no: string | null; billRequest?: { id: number; file_name: string | null } | null } }) {
  const file = bill.billRequest;
  if (!file?.file_name) return <span className="text-xs text-muted-foreground">No file attached</span>;
  return (
    <Button
      size="sm"
      variant="outline"
      title={file.file_name}
      aria-label={`Open bill ${bill.invoice_no ?? ""}`}
      onClick={() => openBillFile(file.id).catch((err) => toast.error("Couldn't open the bill", { description: friendlyError(err) }))}
    >
      <FileText aria-hidden /> Open bill
    </Button>
  );
}

/** Emails a bill with its file to the client: Accounts and the Admin. */
export function EmailBillButton({ bill }: { bill: { id: number; invoice_no: string | null; is_cash?: boolean; billRequest?: { file_name: string | null } | null } }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if ((user?.role !== "ACCOUNTS" && user?.role !== "ADMIN") || bill.is_cash || !bill.billRequest?.file_name) return null;
  return (
    <>
      <Button size="sm" variant="outline" aria-label={`Email bill ${bill.invoice_no ?? ""} to the client`} onClick={() => setOpen(true)}>
        <Mail aria-hidden /> Email to client
      </Button>
      {open && <SendEmailDialog about={{ kind: "invoice", id: bill.id }} title={`Email invoice ${bill.invoice_no ?? ""}`} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The order's bills, each with its file: for the CSM, Accounts, the Admin and the Operations Head. */
export function OrderBills({ order }: { order: OrderBillState }) {
  const bills = order.invoices ?? [];
  return (
    <section className="surface-panel p-3 sm:p-4" aria-label="Bills on this order">
      <h2 className="mb-2 text-sm font-semibold">Bills{bills.length > 0 && ` (${bills.length})`}<OfOrder orderNo={order.order_no} client={order.client_name} person={order.cash_name} /></h2>
      {bills.length === 0 && <p className="text-sm text-muted-foreground">No bill is made for this order yet.</p>}
      <ul className="divide-y text-sm">
        {bills.map((b) => {
          const tax = Number(b.tax_amount ?? 0);
          const total = invoiceTotal(b);
          const received = Number(b.amount_received ?? 0);
          const names = (order.stores ?? []).filter((s) => s.invoice_id === b.id).map((s) => s.store_name);
          return (
          <li key={b.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-2.5">
            <span className="min-w-0">
              <BillNumber orderId={order.id} invoiceId={b.id} no={b.invoice_no} className="font-mono" />
              <span className="block text-xs text-muted-foreground">{day(b.billing_date)}{b.made_by_name && `, by ${b.made_by_name}`}</span>
              {b.promo_name && <span className="block text-xs text-muted-foreground">Promo: {b.promo_name}</span>}
            </span>
            <span>
              <span className="block font-semibold tabular-nums">{formatCurrency(total)}</span>
              <span className="block text-xs tabular-nums text-muted-foreground">{tax > 0 ? `${formatCurrency(Number(b.bill_amount ?? 0))} + ${formatCurrency(tax)} tax` : "No tax added"}</span>
            </span>
            <span>
              <span className={cn("block font-medium", received >= total - 0.005 ? "text-success" : "text-orange-600 dark:text-orange-400")}>
                {received >= total - 0.005 ? "Paid" : `${formatCurrency(total - received)} due`}
              </span>
              <span className="block text-xs tabular-nums text-muted-foreground">{formatCurrency(received)} received</span>
            </span>
            {names.length > 0 && <span className="min-w-0 max-w-xs truncate text-xs text-muted-foreground" title={names.join(", ")}>{names.join(", ")}</span>}
            <span className="ml-auto flex flex-wrap items-center gap-2"><EmailBillButton bill={b} /><BillFileButton bill={b} /></span>
          </li>
          );
        })}
      </ul>
      <OrderPapers orderId={order.id} of={order} />
    </section>
  );
}

/** On the order itself: the Request Bill button, or that Accounts already has the request. */
export function OrderBillAsk({ order }: { order: OrderBillState }) {
  const [asking, setAsking] = useState(false);
  const { bill_request: open, bill_ask: ask } = order;
  if (open)
    return (
      <section className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-500/30 bg-blue-500/5 p-3 text-sm sm:p-4" aria-label="Bill request">
        <ReceiptText className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden />
        <div>
          <div className="font-semibold">Bill requested</div>
          <div className="text-xs text-muted-foreground">
            {open.asker ? `${open.asker.name}, ` : ""}{day(open.created_at)}. Accounts makes it, and it shows here once done. Papers can be added under Bills until then.
          </div>
        </div>
      </section>
    );
  if (!ask) return null;
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-orange-500/30 bg-orange-500/5 p-3 text-sm sm:p-4" aria-label="Bill request">
      <div className="min-w-0">
        <div className="font-semibold">{ask.blocker ? "Bill" : `${formatCurrency(ask.amount)} is ready to bill`}</div>
        <div className="text-xs text-muted-foreground">{ask.blocker ?? "Ask Accounts to make the bill for what is installed."}</div>
        {ask.client_asked_at && (
          <div className="mt-1 text-xs font-medium text-blue-700 dark:text-blue-400">
            The client asked for this bill on {day(ask.client_asked_at)}{ask.client_note ? `: ${ask.client_note}` : ""}
          </div>
        )}
        {ask.sent_back && <div className="mt-1 text-xs text-destructive">Accounts sent the last request back: {ask.sent_back}</div>}
      </div>
      <Button disabled={!!ask.blocker} title={ask.blocker ?? undefined} onClick={() => setAsking(true)}>
        <Send aria-hidden /> Request Bill
      </Button>
      {asking && <RequestBillDialog order={order} amount={ask.amount} onClose={() => setAsking(false)} />}
    </section>
  );
}

/* ------------------------------------------------------------------ installed, not asked for */

/**
 * Orders with installed work whose bill nobody has asked for: the CSM requests it from here, and
 * the accountant reminds the CSMs. `csm` narrows the list to one CSM, as opened from the dashboard.
 */
export function NotRequestedTable({ as, csm, onClearCsm, onOpen }: { as: "csm" | "accounts"; csm?: number; onClearCsm?: () => void; onOpen: (orderId: number) => void }) {
  const accounts = as === "accounts";
  const { user } = useAuth();
  const { data, isLoading, error, refetch } = useQuery(toBillQuery);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [asking, setAsking] = useState<ToBillRow | null>(null);
  const remind = useRemindCsms(() => setPicked(new Set()));
  const unasked = data?.orders.filter((r) => !r.request_id && (!csm || r.csm_id === csm));
  const t = useTableTools(
    unasked,
    {
      Order: (r) => r.order_no,
      CSM: (r) => r.csm_name,
      Client: (r) => r.client_name,
      Installed: (r) => (r.lines_installed >= r.line_count ? "All installed" : "Partly installed"),
      "Order value": { number: (r) => r.order_value, unit: "₹" },
      Billed: { number: (r) => r.billed, unit: "₹" },
      "Bill now": { number: (r) => r.can_bill_now, unit: "₹" },
      "Installed on": { date: (r) => r.waiting_since },
      Waiting: { number: (r) => r.days_waiting, unit: "days" },
    },
    { placeholder: "Search order, client or CSM" },
  );
  if (isLoading) return <LoadingState label="Loading orders…" />;
  if (!data) return <ErrorState title="Couldn't load the orders" error={error} onRetry={() => refetch()} />;

  const remindable = (r: ToBillRow) => !r.cash_review && r.csm_id != null && r.csm_active;
  const tickable = t.rows.filter(remindable);
  // Only what is on screen is reminded, so a filter never hides a ticked order.
  const chosen = tickable.filter((r) => picked.has(r.id)).map((r) => r.id);
  const everyOne = tickable.length > 0 && chosen.length === tickable.length;
  const toggle = (id: number) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {t.bar}
        {csm && (
          <Button size="sm" variant="outline" onClick={onClearCsm}>
            Only {unasked?.[0]?.csm_name ?? "one CSM"} <X aria-hidden /><span className="sr-only">Show every CSM</span>
          </Button>
        )}
        {accounts && (
          <div className="flex items-center gap-2 sm:ml-auto">
            {chosen.length > 0 && (
              <Button size="sm" variant="outline" disabled={remind.isPending} onClick={() => remind.mutate(chosen)}>
                <Send aria-hidden /> Remind about {chosen.length} selected
              </Button>
            )}
            <Button size="sm" disabled={remind.isPending || !data.orders.some((r) => !r.request_id && remindable(r))} onClick={() => remind.mutate(undefined)}>
              {remind.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <BellRing aria-hidden />} Remind all CSMs
            </Button>
          </div>
        )}
      </div>
      <div className="overflow-hidden rounded-xl border">
        <ScrollTable label="Orders with no bill requested">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-orange-500/5">
                {accounts && (
                  <th scope="col" className={cn(TH, "w-10")}>
                    <Checkbox checked={everyOne} onCheckedChange={() => setPicked(everyOne ? new Set() : new Set(tickable.map((r) => r.id)))} disabled={!tickable.length} aria-label="Pick every order shown" />
                  </th>
                )}
                <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Order{t.filter("Order")}{accounts && <> / CSM{t.filter("CSM")}</>}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Client{t.filter("Client")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Installed{t.filter("Installed")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Order value{t.filter("Order value")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Billed{t.filter("Billed")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Bill now{t.filter("Bill now")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Installed on{t.filter("Installed on")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Waiting{t.filter("Waiting")}</th>
                <th scope="col" className={cn(TH, "text-right")}><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && (
                <tr>
                  <td colSpan={10} className="p-8 text-center text-sm text-muted-foreground">
                    {t.narrowed ? "No order matches." : accounts ? "Every installed order has its bill requested." : "Nothing installed is waiting for a bill request."}
                  </td>
                </tr>
              )}
              {t.rows.map((r) => (
                <tr key={r.id} data-focus={r.id} {...rowOpen(() => onOpen(r.id))} className={`${ROW_CLASS} border-b transition-colors last:border-0 hover:bg-orange-500/5`}>
                  {accounts && (
                    <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                      {remindable(r) && <Checkbox checked={picked.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Pick ${r.order_no} to remind its CSM`} />}
                    </td>
                  )}
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <button type="button" onClick={() => onOpen(r.id)} className="font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{r.order_no}<BranchTag of={r} /></button>
                    {(accounts || r.csm_id !== user?.id) && <div className="text-[11px] text-muted-foreground">{r.csm_name}</div>}
                    {r.client_asked_at && <div className="text-xs font-medium text-blue-700 dark:text-blue-400">Client asked {day(r.client_asked_at)}</div>}
                    {r.cash_review && <div className="text-xs font-medium text-orange-700 dark:text-orange-400">Reconcile cash</div>}
                    {!r.cash_review && r.advance_limit > 0 && <div className="text-xs text-primary">Advance limit {formatCurrency(r.advance_limit)}</div>}
                    <BillTags of={r} className="mt-1 flex-col" />
                  </td>
                  <td className="px-4 py-2.5 text-xs"><ClientName name={r.client_name} /></td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs"><InstalledLines done={r.lines_installed} of={r.line_count} /></td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{formatCurrency(r.order_value)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{r.billed > 0 ? formatCurrency(r.billed) : "–"}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-sm font-semibold tabular-nums text-orange-600 dark:text-orange-400">{formatCurrency(r.can_bill_now)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs">{day(r.waiting_since)}</td>
                  <td className="px-4 py-2.5 text-right"><AgingBadge days={r.days_waiting} /></td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                    {!accounts ? (
                      !r.cash_review && <Button size="sm" onClick={() => setAsking(r)}>Request Bill</Button>
                    ) : remindable(r) ? (
                      <>
                        <Button size="sm" variant="outline" disabled={remind.isPending} onClick={() => remind.mutate([r.id])} aria-label={`Remind ${r.csm_name} about ${r.order_no}`}>Remind</Button>
                        {r.reminded_at && <div className="mt-0.5 text-[11px] text-muted-foreground">Reminded {formatDistanceToNow(new Date(r.reminded_at), { addSuffix: true })}</div>}
                      </>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => onOpen(r.id)}>Open</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {asking && <RequestBillDialog order={asking} amount={asking.can_bill_now} onClose={() => setAsking(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ requested */

export function BillRequestTable({ view, as }: { view: BillRequestView; as: "csm" | "accounts" }) {
  const { user } = useAuth();
  const accounts = as === "accounts";
  const making = accounts && view === "open";
  const { data, isLoading, error, refetch } = useBillRequests(view);
  const [openId, setOpenId] = useState<number | null>(null);
  const t = useTableTools(
    data?.requests,
    {
      Order: (r) => r.order_no,
      CSM: (r) => r.csm_name,
      Client: (r) => r.client_name,
      Installed: (r) => (r.lines_installed >= r.line_count ? "All installed" : "Partly installed"),
      Bill: (r) => r.invoice_no ?? "",
      Amount: { number: (r) => r.bill_amount ?? r.can_bill_now, unit: "₹" },
      Requested: { date: (r) => r.created_at },
      Waiting: { number: (r) => r.days_waiting, unit: "days" },
      Status: (r) => STATUS[r.status].label,
    },
    { more: (r) => r.asked_by ?? "", placeholder: "Search order, client, CSM or bill number" },
  );
  if (isLoading) return <LoadingState label="Loading bill requests…" />;
  if (!data) return <ErrorState title="Couldn't load bill requests" error={error} onRetry={() => refetch()} />;
  const open = data.requests.find((r) => r.id === openId);

  return (
    <div className="space-y-3">
      {t.bar}
      <div className="overflow-hidden rounded-xl border">
        <ScrollTable label="Bill requests">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-blue-500/5">
                <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Order{t.filter("Order")}{accounts && <> / CSM{t.filter("CSM")}</>}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Client{t.filter("Client")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Installed{t.filter("Installed")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>{view === "open" ? "Bill now" : "Bill amount"}{t.filter("Amount")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Requested{t.filter("Requested")}</th>
                <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>{view === "open" ? "Waiting" : "Took"}{t.filter("Waiting")}</th>
                {view === "done" && <th scope="col" className={cn(TH, "whitespace-nowrap text-left")}>Bill{t.filter("Bill")}</th>}
                {!making && <th scope="col" className={cn(TH, "whitespace-nowrap text-right")}>Status{t.filter("Status")}</th>}
                {making && <th scope="col" className={TH}><span className="sr-only">Action</span></th>}
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="p-8 text-center text-sm text-muted-foreground">
                    {t.narrowed ? "Nothing matches." : view === "done" ? "Nothing here yet." : accounts ? "No bill is requested right now." : "Accounts has no bill request of yours."}
                  </td>
                </tr>
              )}
              {t.rows.map((r) => (
                <tr key={r.id} data-focus={r.order_id} {...rowOpen(() => setOpenId(r.id))} className={`${ROW_CLASS} border-b transition-colors last:border-0 hover:bg-blue-500/5`}>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <button type="button" onClick={() => setOpenId(r.id)} className="font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{r.order_no}<BranchTag of={r} /></button>
                    {(accounts || r.csm_id !== user?.id) && <div className="text-[11px] text-muted-foreground">{r.csm_name}</div>}
                    <BillTags of={r} className="mt-1 flex-col" />
                  </td>
                  <td className="px-4 py-2.5 text-xs"><ClientName name={r.client_name} /></td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs"><InstalledLines done={r.lines_installed} of={r.line_count} /></td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-sm font-semibold tabular-nums">{view === "done" && r.bill_amount == null ? "–" : formatCurrency(view === "open" ? r.can_bill_now : r.bill_amount!)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs">{day(r.created_at)}</td>
                  <td className="px-4 py-2.5 text-right">{view === "open" ? <AgingBadge days={r.days_waiting} /> : <span className="text-xs tabular-nums">{r.days_waiting}D</span>}</td>
                  {view === "done" && <td className="px-4 py-2.5 text-xs">{r.invoice ? <BillNumber orderId={r.order_id} invoiceId={r.invoice.id} no={r.invoice.invoice_no} /> : (r.invoice_no ?? "–")}</td>}
                  {!making && (
                    <td className="px-4 py-2.5 text-right">
                      <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", STATUS[r.status].cls)}>{r.status === "CANCELLED" && r.return_reason ? "Sent back" : STATUS[r.status].label}</span>
                    </td>
                  )}
                  {making && <td className="px-4 py-2.5 text-right"><Button size="sm" onClick={() => setOpenId(r.id)}>Make Bill</Button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {open && <BillRequestDialog key={open.id} request={open} as={as} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** The request: Accounts makes its bill or sends it back; the CSM sees where it stands. */
export function BillRequestDialog({ request: r, as, onClose }: { request: BillRequest; as: "csm" | "accounts"; onClose: () => void }) {
  const qc = useQueryClient();
  const accounts = as === "accounts";
  const [reason, setReason] = useState<string | null>(null);
  const done = (message: string, description?: string) => {
    toast.success(message, { description });
    refresh(qc);
    onClose();
  };
  const failed = (err: unknown) => toast.error("Not saved", { description: friendlyError(err) });
  const cancel = useMutation({
    mutationFn: () => cancelBillRequest(r.id, reason?.trim()),
    onSuccess: () => done(accounts ? "Sent back to the CSM" : "Request withdrawn"),
    onError: failed,
  });
  const names = r.stores.filter((s) => r.store_ids.includes(s.id)).map((s) => s.store_name);
  const rows: [string, ReactNode][] = [
    ["CSM", r.csm_name],
    ["Requested", `${day(r.created_at)}${r.asked_by && r.asked_by !== r.csm_name ? ` by ${r.asked_by}` : ""}`],
    ["Installed", r.lines_installed >= r.line_count ? "All lines" : `${r.lines_installed} of ${r.line_count} lines`],
    ...(r.status === "CONFIRMED"
      ? ([["Bill number", r.invoice ? <BillNumber key="no" orderId={r.order_id} invoiceId={r.invoice.id} no={r.invoice.invoice_no} /> : (r.invoice_no ?? "–")], ["Amount", formatCurrency(r.bill_amount ?? 0)], ["Tax", formatCurrency(r.tax_amount ?? 0)], ["Total", formatCurrency(invoiceTotal(r))], ["Bill date", day(r.billing_date)], ["Stores", names.join(", ") || "None named"]] as [string, ReactNode][])
      : []),
  ];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bill for {r.order_no}</DialogTitle>
          <DialogDescription>
            <ClientName name={r.client_name} />
            {isOpen(r) && <> · {formatCurrency(r.can_bill_now)} can be billed now, of {formatCurrency(r.order_value)}</>}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[7rem_1fr] gap-y-1.5 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {accounts && isOpen(r) && <OrderDetailsButton orderId={r.order_id} />}
        {r.asked_note && <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">{r.asked_by ?? "Note"}: {r.asked_note}</p>}
        {r.status === "CANCELLED" && r.return_reason && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">Accounts sent it back: {r.return_reason}</p>}
        {r.file_name && (
          <Button variant="outline" size="sm" className="justify-self-start" onClick={() => openBillFile(r.id).catch(failed)}>
            <FileText aria-hidden /> <span className="as-typed max-w-72 truncate">{r.file_name}</span>
          </Button>
        )}
        {(r.papers.length > 0 || (isOpen(r) && !accounts)) && (
          <section aria-label="Papers for Accounts">
            <h3 className="mb-1.5 text-xs font-semibold">Papers for Accounts</h3>
            <RequestPapers requestId={r.id} papers={r.papers} canEdit={isOpen(r) && !accounts} />
          </section>
        )}
        {isOpen(r) && accounts && reason === null && <BillForm r={r} onDone={(no) => done(`Bill ${no} made for ${r.order_no}`, "Open the order to email it to the client.")} onError={failed} onSendBack={() => setReason("")} />}
        {isOpen(r) && accounts && reason !== null && (
          <div className="grid gap-3">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Why can it not be billed yet?" aria-label="Why can it not be billed yet?" autoFocus />
            <DialogFooter className="gap-2 sm:space-x-0">
              <Button variant="ghost" disabled={cancel.isPending} onClick={() => setReason(null)}>Back</Button>
              <Button variant="destructive" disabled={cancel.isPending || reason.trim().length < 3} onClick={() => cancel.mutate()}>Send back to CSM</Button>
            </DialogFooter>
          </div>
        )}
        {isOpen(r) && !accounts && (
          <DialogFooter>
            <Button variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>Withdraw request</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function BillForm({ r, onDone, onError, onSendBack }: { r: BillRequest; onDone: (invoiceNo: string) => void; onError: (e: unknown) => void; onSendBack: () => void }) {
  const today = format(new Date(), "yyyy-MM-dd");
  // A request from before 2026-12-24 may carry what its CSM had already filled in.
  const [no, setNo] = useState(r.invoice_no ?? "");
  const [amount, setAmount] = useState(String(Math.min(r.bill_amount ?? r.can_bill_now, r.can_bill_now)));
  const gst = useBillTax(amount, r.tax_amount);
  const { tax } = gst;
  const [on, setOn] = useState(r.billing_date ? format(new Date(r.billing_date), "yyyy-MM-dd") : today);
  const free = r.stores.filter((s) => s.installed_at && s.invoice_id == null);
  const [stores, setStores] = useState<number[]>(r.store_ids.length ? r.store_ids.filter((id) => free.some((s) => s.id === id)) : free.map((s) => s.id));
  const [promo, setPromo] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const make = useMutation({
    mutationFn: async () => {
      if (file) await uploadBillFile(r.id, file);
      await makeBill(r.id, { invoice_no: no.trim(), bill_amount: Number(amount), tax_amount: Number(tax || 0), billing_date: on, store_ids: stores, promo_name: promo.trim() || null });
    },
    onSuccess: () => onDone(no.trim()),
    onError,
  });
  const over = Number(amount) > r.can_bill_now + 0.005;
  const hasFile = !!file || !!r.file_name;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!over && hasFile && !make.isPending) make.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-4 border-t pt-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium">Invoice number<Input value={no} onChange={(e) => setNo(e.target.value)} maxLength={50} required autoFocus /></label>
        <label className="space-y-1 text-xs font-medium">Bill date<Input type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} required /></label>
        <label className="space-y-1 text-xs font-medium">Amount before tax (₹)<Input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required aria-invalid={over} /></label>
        <BillTaxField tax={gst} className="space-y-1 text-xs font-medium" />
        <label className="space-y-1 text-xs font-medium sm:col-span-2"><span>Promo name <span className="font-normal text-muted-foreground">(Optional)</span></span><Input value={promo} onChange={(e) => setPromo(e.target.value)} maxLength={PROMO_MAX} /></label>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-2 text-sm">
        <span className="text-muted-foreground">Total to receive</span>
        <span className="font-semibold tabular-nums">{formatCurrency(invoiceTotal({ bill_amount: amount || 0, tax_amount: tax || 0 }))}</span>
      </div>
      {over && <p role="alert" className="text-xs text-destructive">Only {formatCurrency(r.can_bill_now)} can be billed now.</p>}
      {free.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="mb-1 text-xs font-medium">Stores on this bill</legend>
          <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border p-1.5">
            {free.map((s) => (
              <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                <Checkbox checked={stores.includes(s.id)} onCheckedChange={() => setStores((c) => (c.includes(s.id) ? c.filter((x) => x !== s.id) : [...c, s.id]))} />
                <span className="min-w-0 flex-1 truncate">{s.store_name}</span>
                <span className="text-xs text-muted-foreground"><NameText>{s.location}</NameText></span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Untick a store the bill does not cover in full.</p>
        </fieldset>
      )}
      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-sm hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring">
        <Paperclip className="h-4 w-4 text-primary" aria-hidden />
        <span className="as-typed min-w-0 flex-1 truncate">{file?.name ?? r.file_name ?? "Attach The Bill (PDF Or Photo, Up To 5 MB)"}</span>
        <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" disabled={make.isPending} onClick={onSendBack}>Send back</Button>
        <Button type="submit" disabled={make.isPending || over || !hasFile}>
          {make.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCircle2 aria-hidden />} Make Bill
        </Button>
      </DialogFooter>
    </form>
  );
}
