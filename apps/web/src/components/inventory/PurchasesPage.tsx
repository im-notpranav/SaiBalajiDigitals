import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Download, Link2, Loader2, Paperclip, Pencil, Plus, ReceiptText, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { addPurchaseFile, amountIn, deletePurchase, downloadPurchases, openPurchaseFile, purchaseQuery, purchasesQuery, removePurchaseFile, setPurchaseGst, stockQuery, suppliersQuery, unpayPurchase, type Purchase, type PurchaseRange } from "@/api/inventory";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { addUp, Field, showDay, todayIst } from "@/components/petty/bits";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAddLink } from "@/hooks/useLinkParam";
import { rowOpen } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { orange, OrderCell, useStockSave } from "./bits";
import { BillFiles, payerText, PayForm, PurchaseForm } from "./PurchaseForms";
import type { StockSearch } from "./search";
import { useGo } from "./StockList";

const ALL = "all";
const num = "text-right tabular-nums";
/** Red as in the owner's sheet: an order's number, and a bill number that stands on more than one row. */
const red = "rounded bg-red-500/15 px-1.5 py-0.5 text-red-700 dark:text-red-300";
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

/** The purchase register in the columns of the owner's sheet (owner, 2027-01-02). */
export function PurchasesPage({ search }: { search: StockSearch }) {
  const go = useGo();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const range: PurchaseRange = { from: search.from, to: search.to, supplier_id: search.supplier, paid: search.paid };
  const { data, error, refetch, isFetching } = useQuery({ ...purchasesQuery(range), placeholderData: (old) => old });
  const suppliers = useQuery(suppliersQuery).data?.suppliers ?? [];
  const write = !!useQuery(stockQuery).data?.can_edit;
  // The link is read once, before the page knows who may write: the form itself waits for that.
  useAddLink("bill", true, () => setAdding(true));
  const t = useTableTools(
    data?.bills,
    {
      Date: { date: (b) => b.bill_date }, "Supplier Name": (b) => b.supplier.name, "In. No": (b) => b.bill_no, "IW No": (b) => b.inward_no ?? "", "Order No": (b) => b.order?.order_no ?? "", Branch: (b) => b.branch ?? "",
      Amount: { number: (b) => b.amount, unit: "₹" }, Payment: (b) => (b.paid_on ? (b.paid_mode ?? "Paid") : "Not Paid"), Admin: (b) => b.bought_by_name ?? "", "Paid By": (b) => b.paid_by_name ?? "", GST2: (b) => (b.gst2b_ok ? "Yes" : "No"),
    },
    { more: (b) => `${b.order?.client_name ?? ""} ${b.remarks ?? ""} ${b.lines.map((l) => l.name).join(" ")}`, placeholder: "Search supplier, bill, order or item" },
  );
  const head = (name: string) => <>{name} {t.filter(name)}</>;
  const download = async () => {
    setBusy(true);
    try {
      await downloadPurchases(range);
    } catch (e) {
      toast.error("Could not download", { description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };
  const today = todayIst();
  const from = search.from ?? data?.from ?? "", to = search.to ?? data?.to ?? today;
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-2 items-end gap-2 print:hidden sm:flex sm:flex-wrap">
        {write && <Button data-key="new" className="col-span-2 h-11" onClick={() => setAdding(true)}><Plus aria-hidden /> Add Purchase Bill</Button>}
        <Field id="pur-from" label="From"><Input id="pur-from" type="date" className="h-11" value={from} max={today} onChange={(e) => e.target.value && go({ from: e.target.value, to })} /></Field>
        <Field id="pur-to" label="To"><Input id="pur-to" type="date" className="h-11" value={to} max={today} onChange={(e) => e.target.value && go({ from, to: e.target.value })} /></Field>
        <div className="col-span-2 flex flex-wrap gap-1.5">
          <Button variant={search.from === monthStart(today) && to === today ? "default" : "outline"} className="h-11" onClick={() => go({ from: monthStart(today), to: today })}>This Month</Button>
          <Button variant={!search.from && !search.to ? "default" : "outline"} className="h-11" onClick={() => go({ from: undefined, to: undefined })}>The Year</Button>
        </div>
        <Field id="pur-supplier" label="Supplier" className="col-span-2 sm:w-56">
          <Select value={search.supplier ? String(search.supplier) : ALL} onValueChange={(v) => go({ supplier: v === ALL ? undefined : Number(v) })}>
            <SelectTrigger id="pur-supplier" className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={ALL}>All Suppliers</SelectItem>{suppliers.map((s) => <SelectItem key={s.id} value={String(s.id)}>{s.name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Button variant="outline" className="col-span-2 h-11 sm:ml-auto" disabled={busy || !data} onClick={() => void download()}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Excel</Button>
      </div>
      <ViewTabs label="Paid or not" className="w-fit" views={[{ key: ALL, label: "All Bills" }, { key: "unpaid", label: "Not Paid" }, { key: "paid", label: "Paid" }]} value={search.paid ?? ALL} onChange={(v) => go({ paid: v === ALL ? undefined : (v as "paid" | "unpaid") })} />
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data ? <LoadingState /> : (
        <>
          <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {([["Purchases", data.totals.amount, `${data.totals.count} bills`, "border-primary/40 bg-primary/10 text-primary"], ["Paid", data.totals.paid, "", "border-primary/40 bg-card text-primary"], ["Not Paid", data.totals.unpaid, `${data.totals.unpaid_count} bills`, cn("col-span-2 border-orange-400/50 bg-orange-500/10 sm:col-span-1", orange)]] as const).map(([label, value, hint, className]) => (
              <div key={label} className={cn("min-w-0 rounded-xl border p-3", className)}>
                <p className="text-xs font-semibold sm:text-sm">{label}</p>
                <p className="mt-0.5 text-lg font-bold tabular-nums sm:text-2xl">{inr(value)}</p>
                {hint && <p className="text-xs font-medium">{hint}</p>}
              </div>
            ))}
          </section>
          {!data.bills.length ? <EmptyState icon={ReceiptText} title="No purchase bills" description={search.paid || search.supplier ? "Nothing matches these filters." : "No bill has a date in these dates."} /> : (
            <>
              {t.bar}
              <div className={cn("surface-panel overflow-hidden rounded-xl border transition-opacity", isFetching && "opacity-70")}>
                <ScrollTable label="Purchase register">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-yellow-300 hover:bg-yellow-300 [&_th]:bg-yellow-300 [&_th]:font-bold [&_th]:text-red-700">
                        <TableHead className="text-center">S.No</TableHead>
                        {["Date", "Supplier Name", "In. No", "IW No", "Order No", "Branch"].map((h) => <TableHead key={h} className="whitespace-nowrap">{head(h)}</TableHead>)}
                        <TableHead className="whitespace-nowrap text-right">{head("Amount")}</TableHead>
                        <TableHead className="whitespace-nowrap">{head("Payment")}</TableHead>
                        <TableHead>Remarks</TableHead>
                        {["Admin", "Paid By", "GST2"].map((h) => <TableHead key={h} className="whitespace-nowrap">{head(h)}</TableHead>)}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {t.rows.map((b, i) => (
                        <TableRow key={b.id} {...rowOpen(() => go({ bill: b.id }))}>
                          <TableCell className="text-center font-bold tabular-nums">{i + 1}</TableCell>
                          <TableCell className="whitespace-nowrap">{showDay(b.bill_date)}</TableCell>
                          <TableCell className="min-w-40 font-medium">{b.supplier.name} {b.files.length > 0 && <Paperclip className="inline h-3.5 w-3.5 text-primary" aria-label="The bill is attached" />}</TableCell>
                          <TableCell className="whitespace-nowrap"><span className={cn("as-typed", b.repeated && cn(red, "font-bold"))} title={b.repeated ? "This supplier and bill number are entered more than once" : undefined}>{b.bill_no}</span></TableCell>
                          <TableCell className="as-typed whitespace-nowrap">{b.inward_no}</TableCell>
                          <TableCell className="whitespace-nowrap">{b.order ? <span className={red}>{b.order.order_no}</span> : "–"}</TableCell>
                          <TableCell className="whitespace-nowrap font-bold text-primary">{b.branch}</TableCell>
                          <TableCell className={cn(num, "font-semibold")}>{inr(b.amount)}{b.maybe_twice && <span className={cn("block whitespace-nowrap text-xs", orange)}>May Be Counted Twice</span>}</TableCell>
                          <TableCell className="whitespace-nowrap">{b.paid_on ? <>{b.paid_mode}<span className="block text-xs text-muted-foreground">{showDay(b.paid_on)}</span></> : <span className={cn("font-semibold", orange)}>Not Paid</span>}</TableCell>
                          <TableCell className="min-w-32">{b.remarks}</TableCell>
                          <TableCell>{b.bought_by_name}</TableCell>
                          <TableCell>{b.paid_by_name}</TableCell>
                          <TableCell>{b.gst2b_ok ? <Check className="h-4 w-4 text-primary" aria-label="Yes" /> : <span className="text-muted-foreground">No</span>}</TableCell>
                        </TableRow>
                      ))}
                      {!t.rows.length && <TableRow><TableCell colSpan={13} className="p-8 text-center text-muted-foreground">Nothing matches. Clear the search or a filter.</TableCell></TableRow>}
                    </TableBody>
                    <TableFooter><TableRow className="font-bold"><TableCell /><TableCell colSpan={6}>Total</TableCell><TableCell className={num}>{inr(addUp(t.rows.map((b) => b.amount)))}</TableCell><TableCell colSpan={5} /></TableRow></TableFooter>
                  </Table>
                </ScrollTable>
              </div>
            </>
          )}
        </>
      )}
      {adding && write && <PurchaseForm onClose={() => setAdding(false)} />}
      {search.bill && <BillDialog key={search.bill} id={search.bill} write={write} onClose={() => go({ bill: undefined })} />}
    </div>
  );
}

/** One bill: what it says, what was on it, its payment and the bill itself. */
function BillDialog({ id, write, onClose }: { id: number; write: boolean; onClose: () => void }) {
  const { data: b, error, refetch } = useQuery(purchaseQuery(id));
  const [mode, setMode] = useState<"edit" | "pay" | "link" | null>(null);
  const remove = useStockSave(() => deletePurchase(id), "Bill deleted", onClose);
  const unpay = useStockSave(() => unpayPurchase(id), "Marked not paid");
  const gst = useStockSave((ok: boolean) => setPurchaseGst(id, ok), "Saved");
  const attach = useStockSave(async (files: File[]) => {
    for (const f of files) await addPurchaseFile(id, f);
  }, "Bill attached");
  const detach = useStockSave((file: number) => removePurchaseFile(id, file), "File removed");
  const busy = [remove, unpay, gst, attach, detach].some((m) => m.isPending);
  if (b && mode === "edit") return <PurchaseForm bill={b} onClose={() => setMode(null)} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{b ? b.supplier.name : "Purchase Bill"}</DialogTitle>
          <DialogDescription>{b ? <>Bill <span className="as-typed">{b.bill_no}</span>, {inr(b.amount)}</> : "Loading"}</DialogDescription>
        </DialogHeader>
        {error ? <ErrorState bare error={error} onRetry={() => void refetch()} /> : !b ? <LoadingState bare /> : (
          <div className="grid min-w-0 gap-4">
            {b.repeated && <p className={cn(red, "px-3 py-2 text-sm font-medium")}>This supplier and bill number are entered more than once. Check that it is not the same bill.</p>}
            {b.maybe_twice && mode !== "link" && (
              <div className="grid gap-2 rounded-lg border border-orange-400/50 bg-orange-500/10 px-3 py-2 text-sm">
                <p><span className={cn("font-semibold", orange)}>May be counted twice.</span> The same amount is in another book: {payerText(b.maybe_twice)}. If it paid this bill, link the two and the money counts once.</p>
                {write && <Button variant="outline" className={cn("h-11 w-fit border-orange-500/60", orange)} disabled={busy} onClick={() => setMode("link")}><Link2 aria-hidden /> Link The Payment</Button>}
              </div>
            )}
            <Facts b={b} />
            {b.lines.length > 0 && (
              <section aria-label="Material" className="rounded-xl border text-sm">
                <ul className="divide-y">{b.lines.map((l) => <li key={l.id} className="flex justify-between gap-3 px-3 py-2"><span className="font-medium">{l.name}</span><span className="whitespace-nowrap font-semibold tabular-nums">{l.size !== 1 && <span className="font-normal text-muted-foreground">{l.qty} × {l.size} = </span>}{amountIn(l.total, l.unit)}</span></li>)}</ul>
                <p className="border-t px-3 py-2 text-xs text-muted-foreground">{b.to_stock ? "This material went into stock." : "Used on the order, so it is not in stock."}</p>
              </section>
            )}
            <BillFiles files={b.files} busy={attach.isPending} onOpen={(f) => void openPurchaseFile(b.id, f)} onAdd={write ? (files) => attach.mutate(files) : undefined} onRemove={write ? (f) => askConfirm(`Remove ${f.file_name}?`) && detach.mutate(f.id) : undefined} />
            {write && (mode === "pay" || mode === "link") && <PayForm key={mode} bill={b} link={mode === "link"} onClose={() => setMode(null)} />}
            {write && mode === null && (
              <div data-actions="" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                {b.paid_on ? <Button variant="outline" className="h-11" disabled={busy} onClick={() => askConfirm("Mark this bill as not paid?") && unpay.mutate(undefined)}><Undo2 aria-hidden /> Not Paid After All</Button> : <Button className="h-11" disabled={busy} onClick={() => setMode("pay")}><Check aria-hidden /> Mark Paid</Button>}
                <Button variant="outline" className="h-11" disabled={busy} onClick={() => gst.mutate(!b.gst2b_ok)}>{b.gst2b_ok ? "Not In GST2" : "Seen In GST2"}</Button>
                <Button variant="outline" className="h-11" disabled={busy} onClick={() => setMode("edit")}><Pencil aria-hidden /> Change</Button>
                <Button variant="outline" className="h-11 border-destructive/50 text-destructive" disabled={busy} onClick={() => askConfirm(`Delete the bill of ${b.supplier.name}? ${b.to_stock ? "Its material leaves the stock too." : ""}`) && remove.mutate(undefined)}><Trash2 aria-hidden /> Delete</Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Facts({ b }: { b: Purchase }) {
  const facts: [string, React.ReactNode][] = [
    ["Bill date", showDay(b.bill_date)],
    ["IW No", b.inward_no && <span className="as-typed">{b.inward_no}</span>],
    ["Order", b.order && <OrderCell order={b.order} />],
    ["Branch", b.branch && <span className="font-bold text-primary">{b.branch}</span>],
    ["Payment", b.paid_on ? <>{showDay(b.paid_on)}, {b.paid_mode}{b.paid_ref && <>, <span className="as-typed">{b.paid_ref}</span></>}{b.paid_by_name && `, paid by ${b.paid_by_name}`}</> : <span className={cn("font-semibold", orange)}>Not paid</span>],
    ["Paid from", b.paid_from && payerText(b.paid_from)],
    ["Bought by", b.bought_by_name],
    ["GST2", b.gst2b_ok ? "Yes" : "No"],
    ["Remarks", b.remarks],
    ["Entered by", b.entered_by],
  ];
  return (
    <dl className="divide-y rounded-xl border text-sm">
      {facts.map(([label, value]) => value ? (
        <div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 px-3 py-2"><dt className="text-muted-foreground">{label}</dt><dd className="break-words font-medium">{value}</dd></div>
      ) : null)}
    </dl>
  );
}
