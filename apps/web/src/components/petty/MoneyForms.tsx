import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { addOpening, addReceipt, closeDay, dayQuery, deleteMove, editClose, editReceipt, type BoxId, type PettyClose, type PettyMode, type PettyOrder, type PettyReceived } from "@/api/petty";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { inr } from "@/lib/format";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { AmountInput, amountOf, DayInput, Field, ModePick, OrderPick, PersonPick, showDay, todayIst, usePettySave, type PersonValue } from "./bits";

function FormDialog({ title, description, ready, busy, save, aside, onSave, onClose, children }: { title: string; description: string; ready: boolean; busy: boolean; save: string; aside?: ReactNode; onSave: () => void; onClose: () => void; children: ReactNode }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !busy) onSave();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">{children}</div>
          <DialogFooter data-dialog-footer="" className="gap-2 sm:space-x-0">
            {aside}
            <Button type="submit" data-key="save" className="h-11" disabled={!ready || busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden />} {save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Money put in the box, or such an amount being corrected. */
export function ReceiveForm({ box, row, onClose }: { box: BoxId; row?: PettyReceived; onClose: () => void }) {
  const [amount, setAmount] = useState(row ? String(row.amount) : "");
  const [mode, setMode] = useState<PettyMode>(row?.mode ?? "CASH");
  const [from, setFrom] = useState<PersonValue>({ id: row?.from_user_id ?? null, name: row?.from_name ?? "" });
  const [day, setDay] = useState(row?.day ?? todayIst());
  const [reference, setReference] = useState(row?.reference ?? "");
  const [order, setOrder] = useState<PettyOrder | null>(row?.order ?? null);
  const [note, setNote] = useState(row?.note ?? "");
  const rupees = amountOf(amount);
  const save = usePettySave(
    () => {
      const data = { day, from_name: from.name, from_user_id: from.id, amount: rupees!, mode, reference: mode === "CASH" ? null : reference.trim() || null, order_id: order?.id ?? null, note: note.trim() || null };
      return row ? editReceipt(row.id, data) : addReceipt(box, data);
    },
    "Saved",
    onClose,
  );
  const remove = usePettySave(() => deleteMove(row!.id), "Removed", onClose);
  const opening = !!row?.is_opening;
  return (
    <FormDialog
      title={opening ? "Change Opening Balance" : row ? "Change Money Received" : "Receive Money"}
      description="Money put in the box. What people bring back from an expense is entered in that expense."
      ready={rupees !== null && (opening || (rupees > 0 && from.name.length >= 2)) && !!day}
      busy={save.isPending || remove.isPending}
      save={row ? "Save" : rupees ? `Receive ${inr(rupees)}` : "Receive"}
      aside={row && <Button type="button" variant="outline" className="h-11 text-destructive" onClick={() => askConfirm(`Remove ${inr(row.amount)} received?`) && remove.mutate(undefined)}><Trash2 aria-hidden /> Remove</Button>}
      onSave={() => save.mutate(undefined)}
      onClose={onClose}
    >
      <Field id="petty-got" label="Amount"><AmountInput id="petty-got" autoFocus value={amount} onChange={setAmount} /></Field>
      <ModePick label="Received By" value={mode} onChange={setMode} />
      {mode !== "CASH" && (
        <Field id="petty-got-ref" label={mode === "UPI" ? "UPI Reference" : "Bank Account Or Reference"} optional className="sm:col-span-2">
          <Input id="petty-got-ref" className="as-typed h-11" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
      )}
      {!opening && <Field id="petty-from" label="Received From"><PersonPick id="petty-from" value={from} onChange={setFrom} /></Field>}
      <Field id="petty-got-day" label="Date"><DayInput id="petty-got-day" value={day} onChange={setDay} /></Field>
      {!opening && <Field id="petty-got-order" label="Order Number" optional className="sm:col-span-2"><OrderPick id="petty-got-order" value={order} onChange={setOrder} /></Field>}
      <Field id="petty-got-note" label="Note" optional className="sm:col-span-2"><Input id="petty-got-note" className="h-11" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}

/** What the box held before its first entry. */
export function OpeningForm({ box, onClose }: { box: BoxId; onClose: () => void }) {
  const [cash, setCash] = useState("");
  const [bank, setBank] = useState("");
  const [day, setDay] = useState(todayIst());
  const save = usePettySave(() => addOpening(box, { day, cash: amountOf(cash)!, bank: amountOf(bank) ?? 0 }), "Opening balance saved", onClose);
  return (
    <FormDialog
      title="Opening Balance"
      description="What is in the box before the first entry. It is entered once."
      ready={amountOf(cash) !== null && (bank === "" || amountOf(bank) !== null) && !!day}
      busy={save.isPending}
      save="Save"
      onSave={() => save.mutate(undefined)}
      onClose={onClose}
    >
      <Field id="petty-open-cash" label="Cash In Counter"><AmountInput id="petty-open-cash" autoFocus value={cash} onChange={setCash} /></Field>
      <Field id="petty-open-bank" label="UPI And Bank" optional><AmountInput id="petty-open-bank" value={bank} onChange={setBank} /></Field>
      <Field id="petty-open-day" label="On"><DayInput id="petty-open-day" value={day} onChange={setDay} /></Field>
    </FormDialog>
  );
}

/** The cash counted against the books. `close` is a day closed before, whose count the Admin corrects. */
export function CloseForm({ box, day: first, close, onClose }: { box: BoxId; day: string; close?: PettyClose; onClose: () => void }) {
  const [day, setDay] = useState(close?.day ?? first);
  const [counted, setCounted] = useState(close ? String(close.cash_counted) : "");
  const [note, setNote] = useState(close?.note ?? "");
  const { data } = useQuery({ ...dayQuery(box, day), enabled: !!day });
  const rupees = amountOf(counted);
  const off = data && rupees !== null ? Math.round((rupees - data.cash_expected) * 100) / 100 : 0;
  const save = usePettySave(
    () => (close ? editClose(close.id, { cash_counted: rupees!, note: note.trim() || null }) : closeDay(box, { day, cash_counted: rupees!, note: note.trim() || null })),
    close ? "Count changed" : `${showDay(day || todayIst())} closed`,
    onClose,
  );
  return (
    <FormDialog
      title={close ? `Change Count Of ${showDay(close.day)}` : "Close The Day"}
      description={close ? "The books stay as they are." : "Count the cash in the box. After this only the Admin can change that day or any day before it."}
      ready={!!data && rupees !== null && (off === 0 || !!note.trim())}
      busy={save.isPending}
      save={close ? "Save" : "Close The Day"}
      onSave={() => save.mutate(undefined)}
      onClose={onClose}
    >
      {!close && <Field id="petty-close-day" label="Day"><DayInput id="petty-close-day" value={day} onChange={setDay} /></Field>}
      <Field id="petty-counted" label="Cash Counted"><AmountInput id="petty-counted" autoFocus value={counted} onChange={setCounted} /></Field>
      <dl className="divide-y rounded-xl border text-sm sm:col-span-2">
        {([
          ["Cash the books say", data ? inr(data.cash_expected) : "…", ""],
          ["Difference", data && rupees !== null ? (off === 0 ? "None" : `${inr(Math.abs(off))} ${off < 0 ? "short" : "too much"}`) : "–", off === 0 ? "" : "text-destructive"],
          ["UPI and bank", data ? inr(data.bank_expected) : "…", ""],
        ] as const).map(([label, value, tone]) => (
          <div key={label} className="flex justify-between gap-4 px-3 py-2"><dt className="text-muted-foreground">{label}</dt><dd className={cn("font-semibold tabular-nums", tone)}>{value}</dd></div>
        ))}
      </dl>
      {!close && !!data?.unsettled && (
        <p className="text-sm text-orange-600 sm:col-span-2 dark:text-orange-400">{data.unsettled} {data.unsettled === 1 ? "entry is" : "entries are"} not settled yet. That can still be done later, on the day the money comes back.</p>
      )}
      <Field id="petty-close-note" label="Note" optional={off === 0} hint={off !== 0 && "Write why the cash differs."} className="sm:col-span-2">
        <Textarea id="petty-close-note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
