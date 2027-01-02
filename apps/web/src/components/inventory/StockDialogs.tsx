import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { addStockItem, amountIn, countStock, editStockItem, takeIn, UNITS, unitShort, type Stock, type StockItem, type StockUnit } from "@/api/inventory";
import { AmountInput, amountOf, Choices, DayInput, Field, todayIst } from "@/components/petty/bits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BranchPick, inStore, LinesEditor, newLine, notWhole, QtyInput, qtyOf, readLines, useStockSave, useStore, WHOLE } from "./bits";

/** A form in a dialog: Ctrl+S saves it, and it stays open while it is being saved. */
function FormDialog({ title, note, busy, ready, save, onSubmit, onClose, children, wide }: { title: string; note: string; busy: boolean; ready: boolean; save: string; onSubmit: () => void; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !busy) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={wide ? "sm:max-w-2xl" : undefined}>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{note}</DialogDescription>
          </DialogHeader>
          {children}
          <DialogFooter data-dialog-footer="">
            <Button type="submit" data-key="save" className="h-11" disabled={!ready || busy}>{busy && <Loader2 className="animate-spin" aria-hidden />} {save}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A new item, or one being changed. Only the Admin is shown its cost, and only the Admin sends one. */
export function ItemForm({ stock, item, onClose }: { stock: Stock; item?: StockItem; onClose: () => void }) {
  const [name, setName] = useState(item?.name ?? "");
  const [unit, setUnit] = useState<StockUnit>(item?.unit ?? "PIECE");
  const [low, setLow] = useState(item?.low_at != null ? String(item.low_at) : "");
  const [cost, setCost] = useState(item?.cost_rate != null ? String(item.cost_rate) : "");
  const [opening, setOpening] = useState("");
  const [active, setActive] = useState(item?.is_active ?? true);
  const [branch, setBranch] = useStore(stock);
  const broken = notWhole(opening, unit);
  const ready = name.trim().length >= 2 && (!low || qtyOf(low, true) !== null) && (!cost || amountOf(cost) !== null) && (!opening || (qtyOf(opening, true) !== null && !broken));
  const save = useStockSave(
    async (): Promise<unknown> => {
      const data = { name: name.trim(), unit, low_at: low ? Number(low) : null, ...(stock.sees_cost ? { cost_rate: cost ? Number(cost) : null } : {}) };
      if (item) return editStockItem(item.id, { ...data, is_active: active });
      return addStockItem({ ...data, opening: Number(opening) > 0 ? { counted: Number(opening), branch_id: branch } : null });
    },
    item ? "Item changed" : "Item added",
    onClose,
  );
  return (
    <FormDialog title={item ? item.name : "Add Item"} note={item ? "A change here shows everywhere the item is used." : "Something the office keeps and gives out."} save={item ? "Save" : "Add Item"} ready={ready} busy={save.isPending} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="item-name" label="Name" className="sm:col-span-2"><Input id="item-name" autoFocus className="h-11" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Counted In" className="sm:col-span-2" hint={item?.unit_fixed ? "Material was already counted in this unit, so it stays." : undefined}>
          {item?.unit_fixed ? <p className="text-sm font-medium">{UNITS.find((u) => u.key === unit)?.label}</p> : <Choices label="Counted in" value={unit} onChange={setUnit} options={UNITS} className="grid grid-cols-3" />}
        </Field>
        <Field id="item-low" label="Low Mark" optional hint={`Shows as low at this many ${unitShort(unit)} or fewer.`}><QtyInput id="item-low" value={low} onChange={setLow} /></Field>
        {stock.sees_cost && <Field id="item-cost" label={`Cost Of One ${UNITS.find((u) => u.key === unit)?.label}`} optional hint="Only the Admin sees it. Orders count their material at it."><AmountInput id="item-cost" value={cost} onChange={setCost} /></Field>}
        {!item && <Field id="item-opening" label="In Stock Now" optional hint={broken ? <span className="font-semibold text-destructive">{WHOLE}</span> : "The opening stock, as counted."}><QtyInput id="item-opening" value={opening} onChange={setOpening} /></Field>}
        {!item && !!opening && stock.branches.length > 0 && <Field id="item-branch" label="Branch"><BranchPick id="item-branch" stock={stock} value={branch} onChange={setBranch} /></Field>}
      </div>
      {item && <label className="flex min-h-11 items-center gap-2.5 text-sm"><Checkbox checked={active} onCheckedChange={(v) => setActive(v === true)} /> Still in use</label>}
    </FormDialog>
  );
}

/** What was counted on the shelf, when the book says otherwise. */
export function CountForm({ stock, item, onClose }: { stock: Stock; item: StockItem; onClose: () => void }) {
  const [branch, setBranch] = useStore(stock);
  const [counted, setCounted] = useState("");
  const [reason, setReason] = useState("");
  const have = inStore(stock, item, branch);
  const broken = notWhole(counted, item.unit);
  const n = broken ? null : qtyOf(counted, true);
  const change = n === null ? null : Math.round((n - have) * 100) / 100;
  const save = useStockSave(() => countStock({ item_id: item.id, counted: n!, reason: reason.trim(), branch_id: branch }), "Count corrected", onClose);
  return (
    <FormDialog title={`Correct Count: ${item.name}`} note={`The book says ${amountIn(have, item.unit)}.`} save="Correct Count" ready={n !== null && change !== 0 && reason.trim().length >= 3} busy={save.isPending} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      {stock.branches.length > 0 && <Field id="count-branch" label="Branch"><BranchPick id="count-branch" stock={stock} value={branch} onChange={setBranch} /></Field>}
      <Field id="count-now" label={`Counted Now (${unitShort(item.unit)})`} hint={broken ? <span className="font-semibold text-destructive">{WHOLE}</span> : change ? `${amountIn(Math.abs(change), item.unit)} ${change > 0 ? "more" : "less"} than the book.` : change === 0 ? "The same as the book." : undefined}>
        <QtyInput id="count-now" autoFocus value={counted} onChange={setCounted} />
      </Field>
      <Field id="count-why" label="Reason"><Input id="count-why" className="h-11" maxLength={300} placeholder="Damaged, counted wrong, opening stock" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

/** Material that came without a bill. One with a bill is entered under Purchases. */
export function InForm({ stock, onClose }: { stock: Stock; onClose: () => void }) {
  const [lines, setLines] = useState([newLine()]);
  const [branch, setBranch] = useStore(stock);
  const [day, setDay] = useState(todayIst());
  const [note, setNote] = useState("");
  const ready = readLines(lines, stock.items);
  const save = useStockSave(() => takeIn({ day, branch_id: branch, note: note.trim() || null, lines: ready! }), "Added to stock", onClose);
  return (
    <FormDialog wide title="Material In, No Bill" note="With a bill, enter it under Purchases instead: the stock fills by itself." save="Add To Stock" ready={!!ready?.length && !!day} busy={save.isPending} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      <LinesEditor id="in" items={stock.items} value={lines} onChange={setLines} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="in-day" label="Date"><DayInput id="in-day" value={day} onChange={setDay} /></Field>
        {stock.branches.length > 0 && <Field id="in-branch" label="Branch"><BranchPick id="in-branch" stock={stock} value={branch} onChange={setBranch} /></Field>}
        <Field id="in-note" label="Where It Came From" optional className="sm:col-span-2"><Input id="in-note" className="h-11" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </FormDialog>
  );
}
