import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { addEntry, addPettyFile, editEntry, optionsQuery, type BoxId, type EntryInput, type PettyBalances, type PettyEntry, type PettyMode, type PettyOrder } from "@/api/petty";
import { formatBytes } from "@/api/payments";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { AmountInput, amountOf, Choices, DayInput, Field, ModePick, OrderPick, PersonPick, PhotoButtons, todayIst, usePettySave, type PersonValue } from "./bits";

const NOBODY = "none";

/**
 * Money given for an expense, or an entry being corrected (owner, 2027-01-02). The amount comes
 * first and Ctrl+S saves from any box. "Fully Spent" saves it settled; otherwise it waits under To
 * Settle until what was spent is known.
 */
export function EntryForm({ box, entry, day, balances, onClose, onSaved }: { box: BoxId; entry?: PettyEntry; day?: string; balances: PettyBalances; onClose: () => void; onSaved?: (e: PettyEntry) => void }) {
  const { data: options } = useQuery(optionsQuery);
  const given = entry?.moves.find((m) => m.kind === "GIVEN");
  const [amount, setAmount] = useState(entry ? String(entry.given) : "");
  const [mode, setMode] = useState<PettyMode>(given?.mode ?? "CASH");
  const [reference, setReference] = useState(given?.reference ?? "");
  const [person, setPerson] = useState<PersonValue>({ id: entry?.person_user_id ?? null, name: entry?.person_name ?? "" });
  const [extra, setExtra] = useState(String(entry?.extra_people ?? 0));
  const [category, setCategory] = useState<string | null>(entry?.category ?? null);
  const [details, setDetails] = useState(entry?.details ?? "");
  const [order, setOrder] = useState<PettyOrder | null>(entry?.order ?? null);
  const [paidBy, setPaidBy] = useState(entry?.paid_by ? String(entry.paid_by.id) : NOBODY);
  const [remarks, setRemarks] = useState(entry?.remarks ?? "");
  const [on, setOn] = useState(entry?.day ?? day ?? todayIst());
  const [files, setFiles] = useState<File[]>([]);
  const [another, setAnother] = useState(false);

  const rupees = amountOf(amount);
  // Said beside the buttons: a button that stays grey must tell why.
  const missing = [!rupees && "amount", person.name.length < 2 && "person", !category && "what for", category === "Other" && !details.trim() && "details", !on && "date"].filter(Boolean);
  const ready = missing.length === 0;
  const save = usePettySave(
    async (fully_spent: boolean) => {
      const data: EntryInput = {
        day: on, person_name: person.name, person_user_id: person.id, extra_people: Number(extra) || 0, order_id: order?.id ?? null, category: category!, details: details.trim(),
        amount: rupees!, mode, reference: mode === "CASH" ? null : reference.trim() || null, paid_by_id: paidBy === NOBODY ? null : Number(paidBy), remarks: remarks.trim() || null,
      };
      if (entry) return editEntry(entry.id, data);
      let saved = await addEntry(box, { ...data, fully_spent });
      // The money is saved whatever happens to a photo; the entry takes it again.
      const failed: string[] = [];
      for (const f of files) saved = await addPettyFile(saved.id, f).catch((err) => (failed.push(`${f.name}: ${friendlyError(err)}`), saved));
      if (failed.length) toast.error("The photo was not attached. Open the entry and add it again.", { description: failed.join(" ") });
      return saved;
    },
    entry ? "Entry changed" : "Saved",
    (saved) => {
      onSaved?.(saved);
      if (entry || !another) return onClose();
      // The next one is mostly of the same day, mode and admin.
      setAmount("");
      setReference("");
      setPerson({ id: null, name: "" });
      setExtra("0");
      setDetails("");
      setRemarks("");
      setFiles([]);
      document.getElementById("petty-amount")?.focus();
    },
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !save.isPending) save.mutate(false);
  };
  // What an entry being corrected gave already is still in reach.
  const has = given ? { ...balances, [given.mode === "CASH" ? "cash" : "bank"]: balances[given.mode === "CASH" ? "cash" : "bank"] + given.amount } : balances;
  // An admin who left still shows on an old entry.
  const admins = options?.admins ?? [];
  const listed = entry?.paid_by && !admins.some((a) => a.id === entry.paid_by!.id) ? [...admins, entry.paid_by] : admins;

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{entry ? "Change Entry" : "Give Money"}</DialogTitle>
            <DialogDescription>{entry ? "What came back or was paid extra is changed in the entry itself." : "Write who got it and what for. What was spent can come later."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="petty-amount" label="Amount Given">
              <AmountInput id="petty-amount" autoFocus value={amount} onChange={setAmount} />
            </Field>
            <ModePick label="Given By" value={mode} onChange={setMode} balances={has} amount={rupees} />
            {mode !== "CASH" && (
              <Field id="petty-ref" label={mode === "UPI" ? "UPI Reference" : "Bank Account Or Reference"} optional className="sm:col-span-2">
                <Input id="petty-ref" className="as-typed h-11" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
              </Field>
            )}
            <Field id="petty-person" label="Person Name">
              <PersonPick id="petty-person" value={person} onChange={setPerson} />
            </Field>
            <Field id="petty-extra" label="Extra People" hint="How many more it is for, such as lunch for two.">
              <Input id="petty-extra" inputMode="numeric" autoComplete="off" className="h-11" value={extra} onFocus={(e) => e.target.select()} onChange={(e) => setExtra(e.target.value.replace(/\D/g, "").slice(0, 3))} />
            </Field>
            <Field label="What For" className="sm:col-span-2">
              <Choices label="What for" value={category} onChange={setCategory} options={(options?.categories ?? (category ? [category] : [])).map((c) => ({ key: c, label: c }))} />
            </Field>
            <Field id="petty-details" label="Details" optional={category !== "Other"} className="sm:col-span-2">
              <Input id="petty-details" className="h-11" maxLength={500} value={details} onChange={(e) => setDetails(e.target.value)} />
            </Field>
            <Field id="petty-order" label="Order Number" optional className="sm:col-span-2">
              <OrderPick id="petty-order" value={order} onChange={setOrder} />
            </Field>
            <Field id="petty-paid-by" label="Paid By (NSD)" optional>
              <Select value={paidBy} onValueChange={setPaidBy}>
                <SelectTrigger id="petty-paid-by" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NOBODY}>Nobody</SelectItem>
                  {listed.map((a) => <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field id="petty-day" label="Date">
              <DayInput id="petty-day" value={on} onChange={setOn} />
            </Field>
            <Field id="petty-remarks" label="Remarks" optional className="sm:col-span-2">
              <Textarea id="petty-remarks" rows={2} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
            {!entry && (
              <Field label="Bill Photo" optional className="sm:col-span-2">
                <PhotoButtons busy={save.isPending} onFiles={(more) => setFiles((f) => [...f, ...more].slice(0, 10))} />
                {files.length > 0 && (
                  <ul className="grid gap-1 text-sm">
                    {files.map((f, i) => (
                      <li key={i} className="flex items-center gap-2">
                        <span className="as-typed min-w-0 flex-1 truncate">{f.name}</span>
                        <span className="text-xs text-muted-foreground">{formatBytes(f.size)}</span>
                        <Button type="button" size="icon" variant="ghost" onClick={() => setFiles((all) => all.filter((_, at) => at !== i))} aria-label={`Remove ${f.name}`}><X aria-hidden /></Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Field>
            )}
          </div>
          {!entry && (
            <label className="flex min-h-11 items-center gap-2.5 text-sm">
              <Checkbox checked={another} onCheckedChange={(v) => setAnother(v === true)} /> Stay here to add another
            </label>
          )}
          <DialogFooter data-dialog-footer="" className="gap-2 sm:items-center sm:space-x-0">
            {!ready && <p className="text-xs text-muted-foreground sm:mr-auto">Still needed: {missing.join(", ")}</p>}
            {!entry && (
              <Button type="button" variant="outline" className="h-11 border-orange-500/60 text-orange-600 dark:text-orange-400" disabled={!ready || save.isPending} onClick={() => save.mutate(true)}>
                Save As Fully Spent
              </Button>
            )}
            <Button type="submit" data-key="save" className="h-11" disabled={!ready || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />} {entry ? "Save" : rupees ? `Give ${inr(rupees)}` : "Give"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
