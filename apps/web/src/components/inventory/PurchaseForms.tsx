import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { addPurchase, addPurchaseFile, editPurchase, payersQuery, payPurchase, purchaseOptionsQuery, stockQuery, suppliersQuery, type Payer, type PayerSearch, type PayInput, type Purchase, type PurchaseFile, type PurchaseInput, type StockOrder } from "@/api/inventory";
import { FileBox } from "@/components/billing/BillPapers";
import { AmountInput, amountOf, DayInput, Field, PhotoButtons, showDay, todayIst, type PersonValue } from "@/components/petty/bits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { BranchPick, LinesEditor, NamePick, newLine, readLines, StockOrderPick, useStockSave, useStore, type DraftLine } from "./bits";

interface PayDraft {
  on: string;
  mode: string;
  ref: string;
  by: PersonValue;
  /** The petty cash entry or payment request whose money it was. */
  from: Payer | null;
}
const PETTY = "Petty Cash", REQUEST = "Payment Request";
/** These two are books of their own, so the bill has to say which entry of them it was. */
const fits = (mode: string, p: Payer) => (mode === PETTY ? p.kind === "petty" : mode === REQUEST ? p.kind === "request" : true);
const payDraft = (p?: Purchase): PayDraft => ({ on: p?.paid_on ?? todayIst(), mode: p?.paid_mode ?? "", ref: p?.paid_ref ?? "", by: { id: p?.paid_by_id ?? null, name: p?.paid_by_name ?? "" }, from: p?.paid_from ?? null });
const payReady = (d: PayDraft) => !!d.on && !!d.mode && d.by.name.length >= 2 && (d.from ? fits(d.mode, d.from) : d.mode !== PETTY && d.mode !== REQUEST);
const payInput = (d: PayDraft): PayInput => ({ paid_on: d.on, paid_mode: d.mode, paid_ref: d.ref.trim() || null, paid_by_id: d.by.id, paid_by_name: d.by.name || null, petty_entry_id: d.from?.kind === "petty" ? d.from.id : null, payment_request_id: d.from?.kind === "request" ? d.from.id : null });
/** "Petty cash, Ravi, 2 Jan, for SBD-12". */
export const payerText = (p: Payer) => [p.kind === "petty" ? "Petty cash" : "Payment request", p.who, showDay(p.on), p.order_no && `for ${p.order_no}`].filter(Boolean).join(", ");

/** The payments that may have paid the bill, the likeliest first. Money linked here counts once. */
function PayerPick({ about, mode, value, onChange }: { about: PayerSearch; mode: string; value: Payer | null; onChange: (p: Payer | null) => void }) {
  const { data, isLoading, error } = useQuery({ ...payersQuery(about), placeholderData: (old) => old });
  const needed = mode === PETTY || mode === REQUEST;
  const found = (data?.payments ?? []).filter((p) => fits(mode, p));
  const list = value && !found.some((p) => p.kind === value.kind && p.id === value.id) ? [value, ...found] : found;
  const label = mode === PETTY ? "Which Petty Cash Entry" : mode === REQUEST ? "Which Payment Request" : "Is It In Petty Cash Or A Payment Request?";
  const nothing = mode === PETTY ? "No petty cash entry fits. Write it in Petty Cash first, as a Purchase." : mode === REQUEST ? "No paid payment request fits. It has to be paid first." : "Nothing there fits this bill.";
  return (
    <Field label={label} optional={!needed} className="sm:col-span-2" hint="Linked, the money counts once: on this bill.">
      {error ? <p className="text-sm text-destructive">{friendlyError(error)}</p> : isLoading ? <p className="text-sm text-muted-foreground">Looking for payments…</p> : !list.length ? <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{nothing}</p> : (
        <ul aria-label={label} data-actions="" className="max-h-56 divide-y overflow-y-auto rounded-lg border bg-card text-sm">
          {list.map((p) => {
            const on = value?.kind === p.kind && value.id === p.id;
            return (
              <li key={`${p.kind}${p.id}`}>
                <button type="button" aria-pressed={on} onClick={() => onChange(on ? null : p)} className={cn("flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", on && "bg-primary/10")}>
                  <span className="flex min-w-0 items-center gap-2"><Check className={cn("h-4 w-4 shrink-0 text-primary", !on && "opacity-0")} aria-hidden /><span className="min-w-0"><span className="block break-words font-medium">{p.what}</span><span className="block text-xs text-muted-foreground">{payerText(p)}</span></span></span>
                  <span className="shrink-0 text-right font-semibold tabular-nums">{inr(p.amount)}{p.left !== undefined && p.left < p.amount && <span className="block text-xs font-normal text-muted-foreground">{inr(p.left)} left</span>}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Field>
  );
}

/** When, how and by whom a bill was paid. */
function PayFields({ value, onChange, about }: { value: PayDraft; onChange: (next: PayDraft) => void; about: Omit<PayerSearch, "amount" | "day"> & { amount: number | null } }) {
  const { data, isLoading } = useQuery(purchaseOptionsQuery);
  const set = (next: Partial<PayDraft>) => onChange({ ...value, ...next });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field id="pay-day" label="Paid On"><DayInput id="pay-day" value={value.on} onChange={(on) => set({ on })} /></Field>
      <Field id="pay-mode" label="How">
        <Select value={value.mode} onValueChange={(mode) => set({ mode, from: value.from && fits(mode, value.from) ? value.from : null })}>
          <SelectTrigger id="pay-mode" className="h-11"><SelectValue placeholder="Pick one" /></SelectTrigger>
          <SelectContent>{(data?.modes ?? (value.mode ? [value.mode] : [])).map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <Field id="pay-by" label="Paid By"><NamePick id="pay-by" value={value.by} onChange={(by) => set({ by })} people={data?.people ?? []} loading={isLoading} /></Field>
      <Field id="pay-ref" label="Reference" optional><Input id="pay-ref" className="as-typed h-11" maxLength={120} placeholder="UTR or cheque number" value={value.ref} onChange={(e) => set({ ref: e.target.value })} /></Field>
      {value.mode && value.on && (about.amount ? <PayerPick about={{ ...about, amount: about.amount, paid_by_id: value.by.id ?? undefined, day: value.on }} mode={value.mode} value={value.from} onChange={(from) => set({ from })} /> : <p className="text-sm text-muted-foreground sm:col-span-2">Enter the amount of the bill to see the payments that fit it.</p>)}
    </div>
  );
}

/** With `link`, the payment the bill may be counted twice with is picked already. */
export function PayForm({ bill, link, onClose }: { bill: Purchase; link?: boolean; onClose: () => void }) {
  const [d, setD] = useState<PayDraft>(() => {
    const was = payDraft(bill);
    const same = link ? bill.maybe_twice : null;
    return same ? { ...was, on: bill.paid_on ?? same.on, from: same, mode: was.mode && fits(was.mode, same) ? was.mode : same.kind === "petty" ? PETTY : REQUEST } : was;
  });
  // It opens under the bill, which on a phone is below what can be seen.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.scrollIntoView({ block: "nearest" }), []);
  const save = useStockSave(() => payPurchase(bill.id, payInput(d)), bill.paid_on ? "Payment saved" : "Marked paid", onClose);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (payReady(d) && !save.isPending) save.mutate(undefined);
  };
  return (
    <form ref={form} onSubmit={submit} className="grid gap-4 rounded-xl border border-primary/40 bg-primary/5 p-3">
      <PayFields value={d} onChange={setD} about={{ bill_id: bill.id, amount: bill.amount, order_id: bill.order?.id, branch_id: bill.branch_id ?? undefined }} />
      <div className="flex gap-2">
        <Button type="submit" data-key="save" className="h-11" disabled={!payReady(d) || save.isPending}>{save.isPending && <Loader2 className="animate-spin" aria-hidden />} {bill.paid_on ? "Save Payment" : "Mark Paid"}</Button>
        <Button type="button" variant="outline" className="h-11" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

const linesOf = (p?: Purchase): DraftLine[] => (p?.lines.length ? p.lines.map((l) => ({ ...newLine(), item_id: l.item_id, qty: String(l.qty), size: l.size === 1 ? "" : String(l.size) })) : [newLine()]);

/** A supplier's bill, new or being corrected. Its material goes into stock only when it is for no client's order. */
export function PurchaseForm({ bill, onClose, onSaved }: { bill?: Purchase; onClose: () => void; onSaved?: (b: Purchase) => void }) {
  const stock = useQuery(stockQuery);
  const suppliers = useQuery(suppliersQuery);
  const options = useQuery(purchaseOptionsQuery);
  const [supplier, setSupplier] = useState<PersonValue>({ id: bill?.supplier.id ?? null, name: bill?.supplier.name ?? "" });
  const [no, setNo] = useState(bill?.bill_no ?? "");
  const [day, setDay] = useState(bill?.bill_date ?? todayIst());
  const [inward, setInward] = useState(bill?.inward_no ?? "");
  const [amount, setAmount] = useState(bill ? String(bill.amount) : "");
  const [order, setOrder] = useState<StockOrder | null>(bill?.order ?? null);
  const [branch, setBranch] = useStore(stock.data, bill?.branch_id);
  const [buyer, setBuyer] = useState<PersonValue>({ id: bill?.bought_by_id ?? null, name: bill?.bought_by_name ?? "" });
  const [gst, setGst] = useState(bill?.gst2b_ok ?? false);
  const [remarks, setRemarks] = useState(bill?.remarks ?? "");
  const [lines, setLines] = useState(() => linesOf(bill));
  const [paid, setPaid] = useState(false);
  const [pay, setPay] = useState(payDraft());
  const [files, setFiles] = useState<File[]>([]);

  const items = stock.data?.items ?? [];
  const sent = readLines(lines, items);
  const rupees = amountOf(amount);
  const real = !!order && !order.is_general;
  const ready = supplier.name.length >= 2 && !!no.trim() && !!day && !!rupees && !!sent && (!paid || payReady(pay));
  const save = useStockSave(
    async () => {
      const data: PurchaseInput = {
        bill_date: day, supplier_id: supplier.id, supplier_name: supplier.id ? null : supplier.name, bill_no: no.trim(), inward_no: inward.trim() || null, order_id: order?.id ?? null,
        branch_id: real ? undefined : branch, amount: rupees!, bought_by_id: buyer.id, bought_by_name: buyer.name || null, gst2b_ok: gst, remarks: remarks.trim() || null, lines: sent!,
      };
      if (bill) return editPurchase(bill.id, data);
      const made = await addPurchase({ ...data, paid: paid ? payInput(pay) : null });
      // The bill is saved whatever happens to a photo; it takes it again when opened.
      const failed: string[] = [];
      for (const f of files) await addPurchaseFile(made.id, f).catch((err) => failed.push(`${f.name}: ${friendlyError(err)}`));
      if (failed.length) toast.error("The photo was not attached. Open the bill and add it again.", { description: failed.join(" ") });
      return made;
    },
    bill ? "Bill changed" : "Bill saved",
    (b) => {
      if (b.repeated) toast.warning("This supplier and bill number are entered more than once", { description: "Both are marked red. Check that it is not the same bill." });
      onSaved?.(b);
      onClose();
    },
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !save.isPending) save.mutate(undefined);
  };
  const listed = (suppliers.data?.suppliers ?? []).filter((s) => s.is_active || s.id === supplier.id);

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{bill ? "Change Purchase Bill" : "Add Purchase Bill"}</DialogTitle>
            <DialogDescription>{bill ? "The stock follows the bill. Material already given out cannot be taken off it." : "A new supplier is added by typing the name."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="pb-supplier" label="Supplier Name"><NamePick id="pb-supplier" value={supplier} onChange={setSupplier} people={listed} loading={suppliers.isLoading} placeholder="Pick or type the supplier" /></Field>
            <Field id="pb-amount" label="Amount" hint="The whole bill, with GST."><AmountInput id="pb-amount" value={amount} onChange={setAmount} /></Field>
            <Field id="pb-no" label="Bill Number (In. No)"><Input id="pb-no" className="as-typed h-11" maxLength={60} value={no} onChange={(e) => setNo(e.target.value)} /></Field>
            <Field id="pb-day" label="Bill Date"><DayInput id="pb-day" value={day} onChange={setDay} /></Field>
            <Field id="pb-inward" label="Inward Number (IW No)" optional><Input id="pb-inward" className="as-typed h-11" maxLength={60} value={inward} onChange={(e) => setInward(e.target.value)} /></Field>
            <Field id="pb-buyer" label="Who Bought It (Admin)" optional><NamePick id="pb-buyer" value={buyer} onChange={setBuyer} people={options.data?.people ?? []} loading={options.isLoading} /></Field>
            <Field id="pb-order" label="Order Number" optional className="sm:col-span-2" hint={real ? "This bill is an expense of the order. Its material does not enter the stock." : "With no order, or on a general number, the material goes into stock."}>
              <StockOrderPick id="pb-order" value={order} onChange={setOrder} />
            </Field>
            {!real && !!stock.data?.branches.length && <Field id="pb-branch" label="Branch"><BranchPick id="pb-branch" stock={stock.data} value={branch} onChange={setBranch} /></Field>}
          </div>
          <Field label="Material On The Bill" optional><LinesEditor id="pb" items={items} value={lines} onChange={setLines} /></Field>
          <Field id="pb-remarks" label="Remarks" optional><Textarea id="pb-remarks" rows={2} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-x-6">
            <label className="flex min-h-11 items-center gap-2.5 text-sm"><Checkbox checked={gst} onCheckedChange={(v) => setGst(v === true)} /> Seen in GST2</label>
            {!bill && <label className="flex min-h-11 items-center gap-2.5 text-sm"><Checkbox checked={paid} onCheckedChange={(v) => setPaid(v === true)} /> Already paid</label>}
          </div>
          {paid && !bill && <PayFields value={pay} onChange={setPay} about={{ amount: rupees, order_id: order?.id, branch_id: real ? undefined : branch }} />}
          {!bill && (
            <Field label="The Bill" optional>
              <PhotoButtons busy={save.isPending} onFiles={(more) => setFiles((f) => [...f, ...more].slice(0, 10))} />
              {files.length > 0 && <FileBox label="Attached" files={files.map((f, i) => ({ key: i, name: f.name, size: f.size, onRemove: () => setFiles((all) => all.filter((_, at) => at !== i)) }))} />}
            </Field>
          )}
          <DialogFooter data-dialog-footer="">
            <Button type="submit" data-key="save" className="h-11" disabled={!ready || save.isPending}>{save.isPending && <Loader2 className="animate-spin" aria-hidden />} {bill ? "Save" : "Save Bill"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The files of a saved bill. */
export function BillFiles({ files, busy, onAdd, onOpen, onRemove }: { files: PurchaseFile[]; busy: boolean; onAdd?: (files: File[]) => void; onOpen: (f: PurchaseFile) => void; onRemove?: (f: PurchaseFile) => void }) {
  return <FileBox label="The bill" busy={busy} onAdd={onAdd} files={files.map((f) => ({ key: f.id, name: f.file_name, size: f.size_bytes, onOpen: () => onOpen(f), onRemove: onRemove && (() => onRemove(f)) }))} />;
}
