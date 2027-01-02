import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { amountIn, findOrdersWithMaterial, findStockOrders, STOCK, unitShort, type LineInput, type Stock, type StockItem, type StockOrder } from "@/api/inventory";
import { ClientName } from "@/components/common/ClientName";
import { OrderPick, type PersonValue } from "@/components/petty/bits";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useBranchPick } from "@/lib/branch";
import { friendlyError } from "@/lib/friendly-error";
import { plainFigure } from "@/lib/sum";
import { cn } from "@/lib/utils";

/** Small pieces the stock and purchase pages share. */

export const orange = "text-orange-600 dark:text-orange-400";

/** One change: says so when saved, says why when not, and loads the stock again. */
export function useStockSave<T, R>(run: (v: T) => Promise<R>, done: string, after?: (r: R, v: T) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (r, v) => {
      toast.success(done);
      after?.(r, v);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: STOCK });
      // An order's expenses count its material and its purchases.
      void qc.invalidateQueries({ queryKey: ["order"] });
      void qc.invalidateQueries({ queryKey: ["pending-tasks"] });
    },
  });
}

/** A quantity with up to two decimals, or null while it is not one. Nil counts only where `nil` says so. */
export const qtyOf = (text: string, nil = false): number | null => (/^\d+(\.\d{1,2})?$/.test(text) && (nil || Number(text) > 0) ? Number(text) : null);

/** Pieces are counted whole, so 2.5 of them is a slip. */
export const notWhole = (text: string, unit: string | undefined) => unit === "PIECE" && !!text && !Number.isInteger(Number(text));
export const WHOLE = "Pieces are counted whole. Enter a whole number.";

export function QtyInput({ value, onChange, className, ...props }: Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & { value: string; onChange: (v: string) => void }) {
  return <Input inputMode="decimal" autoComplete="off" placeholder="0" {...props} className={cn("h-11 text-right tabular-nums", className)} value={value} onChange={(e) => onChange(plainFigure(e.target.value).slice(0, 10))} />;
}

/** With `back`, only the orders that still have material to bring back. */
export const StockOrderPick = ({ back, ...p }: { id: string; value: StockOrder | null; onChange: (o: StockOrder | null) => void; back?: boolean }) => <OrderPick {...p} find={back ? findOrdersWithMaterial : findStockOrders} source={back ? "inventory-orders-back" : "inventory-orders"} />;

export function OrderCell({ order }: { order: StockOrder | null }) {
  if (!order) return <span className="text-muted-foreground">–</span>;
  return <><span className="font-semibold text-primary">{order.order_no}</span> <span className="text-muted-foreground"><ClientName name={order.client_name} /></span></>;
}

/** Someone of the company, or a name typed by hand. */
export function NamePick({ id, value, onChange, people, loading, placeholder = "Pick or type a name" }: { id: string; value: PersonValue; onChange: (p: PersonValue) => void; people: { id: number; name: string }[]; loading?: boolean; placeholder?: string }) {
  const nameOf = (key: string) => (key.startsWith("#") ? (people.find((p) => `#${p.id}` === key)?.name ?? value.name) : key);
  return (
    <Combobox
      id={id}
      className="h-11"
      value={value.id ? `#${value.id}` : value.name}
      options={people.map((p) => `#${p.id}`)}
      labelOf={nameOf}
      isLoading={loading}
      placeholder={placeholder}
      onChange={(key) => onChange(key.startsWith("#") ? { id: Number(key.slice(1)), name: nameOf(key) } : { id: null, name: key.trim() })}
    />
  );
}

/**
 * The store a form works on: the branch picked in the top bar until another is picked in the form,
 * so a count never lands in the store of a branch nobody is looking at. None for someone of one branch.
 */
export function useStore(stock: Stock | undefined, first?: number | null): [number | undefined, (id: number) => void] {
  const [own, setOwn] = useState<number | undefined>(first ?? undefined);
  const top = useBranchPick().branch?.id;
  const branches = stock?.branches ?? [];
  return [branches.length ? (own ?? (branches.some((b) => b.id === top) ? top : branches[0]!.id)) : undefined, setOwn];
}

/** Which branch's store, for someone who works for several. Nothing to pick for everyone else. */
export function BranchPick({ id, stock, value, onChange }: { id: string; stock: Stock; value: number | undefined; onChange: (id: number) => void }) {
  return (
    <Select value={value ? String(value) : ""} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger id={id} className="h-11"><SelectValue placeholder="Pick the branch" /></SelectTrigger>
      <SelectContent>{stock.branches.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
    </Select>
  );
}
/** What is in the store someone gives from: of the branch picked, or all there is for one of a branch. */
export const inStore = (stock: Stock, item: StockItem, branch: number | undefined) => (stock.branches.length ? (item.by_branch.find((b) => b.branch_id === branch)?.qty ?? 0) : item.in_stock);

// ---------------------------------------------------------------------------
// The items of a bill, or of what is given
// ---------------------------------------------------------------------------

export interface DraftLine {
  key: number;
  item_id: number | null;
  qty: string;
  size: string;
}
let made = 0;
export const newLine = (): DraftLine => ({ key: ++made, item_id: null, qty: "", size: "" });

/** The lines as they are sent, or null while one is not complete. Lines never touched are left out. */
export function readLines(lines: DraftLine[], items: StockItem[]): LineInput[] | null {
  const out: LineInput[] = [];
  for (const l of lines) {
    if (!l.item_id && !l.qty && !l.size) continue;
    const item = items.find((i) => i.id === l.item_id);
    const qty = qtyOf(l.qty);
    const size = item?.unit === "PIECE" ? 1 : l.size ? qtyOf(l.size) : 1;
    if (!item || qty === null || size === null || (item.unit === "PIECE" && !Number.isInteger(qty))) return null;
    out.push({ item_id: item.id, qty, size });
  }
  return out;
}

/**
 * Items with their quantity, and for metres and square feet the size of each: 3 pipes of 6 m are
 * 18 m. With `left` each line says what is in stock and turns red when it is not enough.
 */
export function LinesEditor({ id, items, value, onChange, left }: { id: string; items: StockItem[]; value: DraftLine[]; onChange: (next: DraftLine[]) => void; left?: (item: StockItem) => number }) {
  const active = useMemo(() => items.filter((i) => i.is_active), [items]);
  const set = (key: number, next: Partial<DraftLine>) => onChange(value.map((l) => (l.key === key ? { ...l, ...next } : l)));
  const wanted = new Map<number, number>();
  const totalOf = (l: DraftLine, item: StockItem | undefined) => (item && qtyOf(l.qty) ? Math.round(qtyOf(l.qty)! * (item.unit === "PIECE" ? 1 : (qtyOf(l.size) ?? 1)) * 100) / 100 : 0);
  for (const l of value) if (l.item_id) wanted.set(l.item_id, (wanted.get(l.item_id) ?? 0) + totalOf(l, items.find((i) => i.id === l.item_id)));
  return (
    <div className="grid gap-2">
      <ul className="grid gap-2">
        {value.map((l, at) => {
          const item = items.find((i) => i.id === l.item_id);
          const total = totalOf(l, item);
          const have = item && left?.(item);
          const short = have !== undefined && item && (wanted.get(item.id) ?? 0) > have;
          const pieces = !item || item.unit === "PIECE";
          const broken = notWhole(l.qty, item?.unit);
          const name = item?.name ?? `item ${at + 1}`;
          return (
            <li key={l.key} className={cn("grid gap-2 rounded-lg border p-2", short && "border-destructive bg-destructive/5")}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <label htmlFor={`${id}-item-${at}`} className="sr-only">Item {at + 1}</label>
                  <Combobox
                    id={`${id}-item-${at}`}
                    className="h-11"
                    listOnly
                    value={item ? String(item.id) : ""}
                    options={active.map((i) => String(i.id))}
                    labelOf={(v) => items.find((i) => String(i.id) === v)?.name ?? v}
                    placeholder="Pick the item"
                    emptyText="Not in the list. Add it under Stock first."
                    onChange={(v) => set(l.key, { item_id: Number(v) })}
                  />
                </div>
                {value.length > 1 && <Button type="button" size="icon" variant="ghost" className="h-11 w-11 shrink-0" aria-label={`Remove ${name}`} onClick={() => onChange(value.filter((x) => x.key !== l.key))}><X aria-hidden /></Button>}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <QtyInput aria-label={`How many of ${name}`} className="w-24" value={l.qty} onChange={(qty) => set(l.key, { qty })} />
                {pieces ? <span className="text-muted-foreground">pcs</span> : (
                  <>
                    <span className="text-muted-foreground" aria-hidden>×</span>
                    <QtyInput aria-label={`Size of each ${name}, in ${unitShort(item.unit)}`} placeholder="1" className="w-24" value={l.size} onChange={(size) => set(l.key, { size })} />
                    <span className="font-semibold tabular-nums">{unitShort(item.unit)}{total > 0 && ` = ${amountIn(total, item.unit)}`}</span>
                  </>
                )}
                {item && have !== undefined && <span className={cn("ml-auto text-xs", short ? "font-semibold text-destructive" : "text-muted-foreground")}>{amountIn(have, item.unit)} in stock{short && ". Not enough."}</span>}
                {broken && <span className="w-full text-xs font-semibold text-destructive">{WHOLE}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="outline" className="h-11 w-fit border-primary/40 text-primary" onClick={() => onChange([...value, newLine()])}><Plus aria-hidden /> Add Item</Button>
    </div>
  );
}

/** Whether every line can be given from what is there. */
export function enough(lines: LineInput[], items: StockItem[], left: (item: StockItem) => number) {
  const wanted = new Map<number, number>();
  for (const l of lines) wanted.set(l.item_id, (wanted.get(l.item_id) ?? 0) + l.qty * l.size);
  return [...wanted].every(([id, n]) => n <= left(items.find((i) => i.id === id)!) + 0.001);
}
