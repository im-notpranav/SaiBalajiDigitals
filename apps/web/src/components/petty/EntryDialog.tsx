import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Loader2, Pencil, Trash2, X } from "lucide-react";
import { addMove, addPettyFile, deleteEntry, deleteMove, entryQuery, modeName, pettyFileUrl, removePettyFile, settleEntry, type BoxId, type PettyBalances, type PettyEntry, type PettyMode } from "@/api/petty";
import { formatBytes } from "@/api/payments";
import { ClientName } from "@/components/common/ClientName";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { inr } from "@/lib/format";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { AmountInput, amountOf, Choices, DayInput, Field, ModePick, PhotoButtons, showDay, todayIst, usePettySave } from "./bits";
import { EntryForm } from "./EntryForm";

const KIND = { GIVEN: "Given", RETURNED: "Returned", EXTRA: "Extra Paid" } as const;

/** One expense: settle it, see every amount of it, and its bill. */
export function EntryDialog({ id, box, balances, onClose }: { id: number; box: BoxId; balances: PettyBalances; onClose: () => void }) {
  const { data: e, error, refetch } = useQuery(entryQuery(id));
  const [editing, setEditing] = useState(false);
  const [more, setMore] = useState(false);
  const remove = usePettySave(() => deleteEntry(id), "Entry deleted", onClose);
  const undo = usePettySave((move: number) => deleteMove(move), "Amount removed");
  const attach = usePettySave(async (files: File[]) => {
    for (const f of files) await addPettyFile(id, f);
  }, "Bill attached");
  const detach = usePettySave((file: number) => removePettyFile(id, file), "File removed");

  if (e && editing) return <EntryForm box={box} entry={e} balances={balances} onClose={() => setEditing(false)} />;
  const facts: [string, React.ReactNode][] = e
    ? [
        ["Date", showDay(e.day)],
        ["What for", e.details ? `${e.category}: ${e.details}` : e.category],
        ["Extra people", e.extra_people || null],
        ["Order", e.order && <><span className="font-semibold text-primary">{e.order.order_no}</span> · <ClientName name={e.order.client_name} /></>],
        ["Paid By (NSD)", e.paid_by?.name],
        ["Remarks", e.remarks],
      ]
    : [];
  const busy = remove.isPending || undo.isPending || attach.isPending || detach.isPending;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{e ? e.person_name : "Petty Cash Entry"}</DialogTitle>
          <DialogDescription>{e ? (e.settled ? `Settled. ${inr(e.net)} spent.` : `${inr(e.net)} given and not settled yet.`) : "Loading"}</DialogDescription>
        </DialogHeader>
        {error ? <ErrorState bare error={error} onRetry={() => void refetch()} /> : !e ? <LoadingState bare /> : (
          <div className="grid min-w-0 gap-4">
            {!e.settled && e.can_settle && <Settle key={e.net} entry={e} balances={balances} onDone={onClose} />}
            <dl className="divide-y rounded-xl border text-sm">
              {facts.map(([label, value]) =>
                value ? (
                  <div key={label} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 px-3 py-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="break-words font-medium">{value}</dd>
                  </div>
                ) : null,
              )}
            </dl>
            <section aria-label="Amounts" className="rounded-xl border text-sm">
              <ul className="divide-y">
                {e.moves.map((m) => (
                  <li key={m.id} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{KIND[m.kind]}</span>
                      <span className="block text-xs text-muted-foreground">{showDay(m.day)}, {modeName(m.mode)}{m.reference && <>, <span className="as-typed">{m.reference}</span></>}</span>
                    </span>
                    <span className={cn("font-semibold tabular-nums", m.kind === "RETURNED" ? "text-primary" : "text-orange-600 dark:text-orange-400")}>{m.kind === "RETURNED" ? "+" : "−"}{inr(m.amount)}</span>
                    {m.can_remove && (
                      <Button size="icon" variant="ghost" disabled={busy} aria-label={`Remove ${KIND[m.kind]} ${inr(m.amount)}`} onClick={() => askConfirm(`Remove ${inr(m.amount)}? The entry then waits to be settled again.`) && undo.mutate(m.id)}>
                        <X aria-hidden />
                      </Button>
                    )}
                  </li>
                ))}
                <li className="flex justify-between bg-orange-500/10 px-3 py-2 font-bold"><span>{e.settled ? "Spent" : "With Them"}</span><span className="tabular-nums">{inr(e.net)}</span></li>
              </ul>
            </section>
            {e.can_settle && (more ? <More entry={e} balances={balances} onDone={() => setMore(false)} /> : (
              <Button variant="outline" className="h-11" onClick={() => setMore(true)}>{e.settled ? "Add Extra Paid Or Returned Later" : "Add A Part Returned Or Extra Paid"}</Button>
            ))}
            <section aria-label="Bill" className="grid gap-2">
              <h3 className="text-sm font-semibold">Bill Photo</h3>
              {e.files.length === 0 && !e.can_settle && <p className="text-sm text-muted-foreground">No bill attached.</p>}
              {e.files.length > 0 && (
                <ul className="grid gap-1.5 text-sm">
                  {e.files.map((f) => (
                    <li key={f.id} className="flex items-center gap-2">
                      <a href={pettyFileUrl(e.id, f.id)} target="_blank" rel="noopener" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {f.mime.startsWith("image/") ? <img src={pettyFileUrl(e.id, f.id)} alt="" className="h-11 w-11 shrink-0 rounded border object-cover" /> : <FileText className="h-5 w-5 shrink-0" aria-hidden />}
                        <span className="as-typed truncate">{f.file_name}</span>
                      </a>
                      <span className="text-xs text-muted-foreground">{formatBytes(f.size_bytes)}</span>
                      {e.can_edit && <Button size="icon" variant="ghost" disabled={busy} aria-label={`Remove ${f.file_name}`} onClick={() => askConfirm(`Remove ${f.file_name}?`) && detach.mutate(f.id)}><X aria-hidden /></Button>}
                    </li>
                  ))}
                </ul>
              )}
              {e.can_settle && <PhotoButtons busy={attach.isPending} onFiles={(files) => attach.mutate(files)} />}
            </section>
            {e.can_edit ? (
              <div data-actions="" className="grid grid-cols-2 gap-2">
                <Button variant="outline" className="h-11" disabled={busy} onClick={() => setEditing(true)}><Pencil aria-hidden /> Change</Button>
                <Button variant="outline" className="h-11 text-destructive" disabled={busy} onClick={() => askConfirm(`Delete this entry of ${inr(e.given)} to ${e.person_name}? This cannot be undone.`) && remove.mutate(undefined)}><Trash2 aria-hidden /> Delete</Button>
              </div>
            ) : e.can_settle && <p className="text-xs text-muted-foreground">{showDay(e.day)} is closed. Only the Admin can change or delete this entry.</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Given 100, spent 80, returned 20 by UPI": type what was spent, pick how the rest came back, and
 * save. Above what was given, the same box pays them the extra.
 */
function Settle({ entry: e, balances, onDone }: { entry: PettyEntry; balances: PettyBalances; onDone: () => void }) {
  const [spent, setSpent] = useState("");
  const [mode, setMode] = useState<PettyMode>("CASH");
  const [day, setDay] = useState(todayIst());
  const [reference, setReference] = useState("");
  const rupees = amountOf(spent);
  const left = rupees === null ? null : Math.round((e.net - rupees) * 100) / 100;
  const save = usePettySave(
    (full: boolean) => settleEntry(e.id, full ? { fully_spent: true } : { spent: rupees!, mode, day, reference: mode === "CASH" ? null : reference.trim() || null }),
    "Settled",
    onDone,
  );
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (rupees !== null && day && !save.isPending) save.mutate(false);
  };
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-xl border-2 border-primary/40 bg-primary/5 p-3">
      <Field id="petty-spent" label={`How Much Of ${inr(e.net)} Was Spent?`}>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1"><AmountInput id="petty-spent" autoFocus className="bg-card" value={spent} onChange={setSpent} /></div>
          <Button type="button" variant="outline" className="h-11 border-orange-500/60 text-orange-600 dark:text-orange-400" disabled={save.isPending} onClick={() => save.mutate(true)}>Fully Spent</Button>
        </div>
      </Field>
      {left !== null && left !== 0 && (
        <>
          <p role="status" className={cn("text-sm font-semibold", left > 0 ? "text-primary" : "text-orange-600 dark:text-orange-400")}>
            {left > 0 ? `${inr(left)} comes back to the box.` : `${inr(-left)} extra is paid to ${e.person_name}.`}
          </p>
          <ModePick label={left > 0 ? "Returned By" : "Paid By"} value={mode} onChange={setMode} {...(left < 0 ? { balances, amount: -left } : {})} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="petty-settle-day" label="On"><DayInput id="petty-settle-day" value={day} onChange={setDay} /></Field>
            {mode !== "CASH" && <Field id="petty-settle-ref" label="Reference" optional><Input id="petty-settle-ref" className="as-typed h-11" maxLength={100} value={reference} onChange={(x) => setReference(x.target.value)} /></Field>}
          </div>
        </>
      )}
      <Button type="submit" data-key="save" className="h-11" disabled={rupees === null || !day || save.isPending}>
        {save.isPending && <Loader2 className="animate-spin" aria-hidden />} Settle
      </Button>
    </form>
  );
}

/** A part that came back while the rest is still out, or an extra amount paid later. */
function More({ entry: e, balances, onDone }: { entry: PettyEntry; balances: PettyBalances; onDone: () => void }) {
  const [kind, setKind] = useState<"RETURNED" | "EXTRA">("EXTRA");
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<PettyMode>("CASH");
  const [day, setDay] = useState(todayIst());
  const [reference, setReference] = useState("");
  const rupees = amountOf(amount);
  const save = usePettySave(() => addMove(e.id, { kind, amount: rupees!, mode, day, reference: mode === "CASH" ? null : reference.trim() || null }), "Saved", onDone);
  return (
    <form
      className="grid gap-3 rounded-xl border p-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (rupees && day && !save.isPending) save.mutate(undefined);
      }}
    >
      <Choices label="What happened" value={kind} onChange={setKind} options={[{ key: "EXTRA", label: "Extra Paid To Them" }, { key: "RETURNED", label: "Returned By Them" }]} className="grid grid-cols-2" />
      <Field id="petty-more" label="Amount"><AmountInput id="petty-more" autoFocus value={amount} onChange={setAmount} /></Field>
      <ModePick value={mode} onChange={setMode} {...(kind === "EXTRA" ? { balances, amount: rupees } : {})} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="petty-more-day" label="On"><DayInput id="petty-more-day" value={day} onChange={setDay} /></Field>
        {mode !== "CASH" && <Field id="petty-more-ref" label="Reference" optional><Input id="petty-more-ref" className="as-typed h-11" maxLength={100} value={reference} onChange={(x) => setReference(x.target.value)} /></Field>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="h-11" onClick={onDone}>Cancel</Button>
        <Button type="submit" className="h-11" disabled={!rupees || !day || save.isPending}>Save</Button>
      </div>
    </form>
  );
}
