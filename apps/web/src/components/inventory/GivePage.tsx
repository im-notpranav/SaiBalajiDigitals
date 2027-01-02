import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { HardHat, Loader2, PackageOpen, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { amountIn, giveOut, goingOutQuery, materialQuery, stockQuery, takeBack, unitShort, type GiveInput, type GoingOut, type LineInput, type StockOrder } from "@/api/inventory";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { DayInput, Field, todayIst, type PersonValue } from "@/components/petty/bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAddLink } from "@/hooks/useLinkParam";
import { cn } from "@/lib/utils";
import { BranchPick, enough, inStore, LinesEditor, NamePick, newLine, notWhole, orange, QtyInput, qtyOf, readLines, StockOrderPick, useStockSave, useStore, WHOLE } from "./bits";
import { MaterialTable } from "./MaterialGiven";
import type { StockSearch } from "./search";
import { useGo } from "./StockList";

const NOBODY: PersonValue = { id: null, name: "" };

/**
 * Material for an order (owner, 2027-01-02): who goes out today comes first, each with their order,
 * so one tap fills both. Unused material comes back on the same page.
 */
export function GivePage({ search }: { search: StockSearch }) {
  const go = useGo();
  const stock = useQuery(stockQuery);
  const going = useQuery(goingOutQuery);
  const material = useQuery({ ...materialQuery(search.order ?? 0), enabled: !!search.order });
  const [back, setBack] = useState(false);
  const [picked, setPicked] = useState<StockOrder | null>(null);
  const [person, setPerson] = useState<PersonValue>(NOBODY);
  const [lines, setLines] = useState([newLine()]);
  const [returned, setReturned] = useState<Record<number, string>>({});
  const [store, setStore] = useStore(stock.data);
  const [day, setDay] = useState(todayIst());
  const [note, setNote] = useState("");
  useAddLink("return", true, () => setBack(true));

  const order = !search.order ? null : picked?.id === search.order ? picked : (material.data?.order ?? null);
  const pickOrder = (o: StockOrder | null) => {
    setPicked(o);
    setReturned({});
    go({ order: o?.id });
  };
  const clear = () => {
    setLines([newLine()]);
    setReturned({});
    setNote("");
  };
  const save = useStockSave(
    async (d: GiveInput) => (back ? (await takeBack(d), { low: [] as string[] }) : giveOut(d)),
    back ? "Material taken back" : "Material given",
    ({ low }) => {
      if (low.length) toast.warning("Stock is low", { description: low.join(", ") });
      clear();
    },
  );
  if (stock.error) return <ErrorState error={stock.error} onRetry={() => void stock.refetch()} />;
  if (!stock.data) return <LoadingState />;
  const s = stock.data;
  const left = (i: (typeof s.items)[number]) => inStore(s, i, store);
  const people = going.data?.people ?? [];
  const today = people.filter((p) => p.today.length);
  const has = (material.data?.items ?? []).filter((i) => i.left > 0);

  const giving = readLines(lines, s.items);
  const coming: LineInput[] = has.flatMap((i) => (qtyOf(returned[i.item_id] ?? "") ? [{ item_id: i.item_id, qty: qtyOf(returned[i.item_id]!)!, size: 1 }] : []));
  const tooMany = has.some((i) => (qtyOf(returned[i.item_id] ?? "") ?? 0) > i.left);
  const broken = has.some((i) => notWhole(returned[i.item_id] ?? "", i.unit));
  const ready = !!order && !!day && (back ? coming.length > 0 && !tooMany && !broken : !!giving?.length && person.name.length >= 2 && enough(giving, s.items, left));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || save.isPending) return;
    save.mutate({ order_id: order!.id, person_id: person.id, person_name: person.name || null, day, branch_id: store, note: note.trim() || null, lines: back ? coming : giving! });
  };
  const take = (p: GoingOut, o: StockOrder | null) => {
    setPerson({ id: p.id, name: p.name });
    if (o) pickOrder(o);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <form onSubmit={submit} className="surface-panel grid min-w-0 gap-4 rounded-xl border p-3 sm:p-4">
        <ViewTabs label="Give or take back" className="w-fit" views={[{ key: "give", label: "Give Material" }, { key: "back", label: "Take Back" }]} value={back ? "back" : "give"} onChange={(v) => setBack(v === "back")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="give-order" label="Order" className="sm:col-span-2"><StockOrderPick id="give-order" back={back} value={order} onChange={pickOrder} /></Field>
          <Field id="give-person" label={back ? "Brought By" : "Who Takes It"} optional={back}><NamePick id="give-person" value={person} onChange={setPerson} people={people} loading={going.isLoading} /></Field>
          <Field id="give-day" label="Date"><DayInput id="give-day" value={day} onChange={setDay} /></Field>
          {s.branches.length > 0 && <Field id="give-branch" label={back ? "Back To The Store Of" : "From The Store Of"}><BranchPick id="give-branch" stock={s} value={store} onChange={setStore} /></Field>}
          <Field id="give-note" label="Note" optional className={s.branches.length ? undefined : "sm:col-span-2"}><Input id="give-note" className="h-11" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        {!back ? (
          <Field label="Material"><LinesEditor id="give" items={s.items} value={lines} onChange={setLines} left={left} /></Field>
        ) : !order ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">Pick the order the material was given to.</p>
        ) : material.isLoading ? <LoadingState bare /> : !has.length ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">This order has no material to bring back.</p>
        ) : (
          <ul className="grid gap-2" aria-label="Material to bring back">
            {has.map((i) => {
              const over = (qtyOf(returned[i.item_id] ?? "") ?? 0) > i.left;
              return (
                <li key={i.item_id} className={cn("flex flex-wrap items-center gap-2 rounded-lg border p-2", over && "border-destructive bg-destructive/5")}>
                  <span className="min-w-32 flex-1"><span className="block font-medium">{i.name}</span><span className={cn("text-xs", over ? "font-semibold text-destructive" : "text-muted-foreground")}>{amountIn(i.left, i.unit)} with the order</span></span>
                  <QtyInput className="w-24" aria-label={`How much of ${i.name} came back, in ${unitShort(i.unit)}`} value={returned[i.item_id] ?? ""} onChange={(v) => setReturned((r) => ({ ...r, [i.item_id]: v }))} />
                  <span className="text-sm text-muted-foreground">{unitShort(i.unit)}</span>
                  <Button type="button" variant="outline" className="h-11" onClick={() => setReturned((r) => ({ ...r, [i.item_id]: String(i.left) }))}>All</Button>
                  {notWhole(returned[i.item_id] ?? "", i.unit) && <span className="w-full text-xs font-semibold text-destructive">{WHOLE}</span>}
                </li>
              );
            })}
          </ul>
        )}
        <Button type="submit" data-key="save" className={cn("h-11 w-full sm:w-fit", !back && "bg-orange-600 text-white hover:bg-orange-700")} disabled={!ready || save.isPending}>
          {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : back ? <Undo2 aria-hidden /> : <PackageOpen aria-hidden />} {back ? "Take Back Into Stock" : "Give Material"}
        </Button>
      </form>
      <div className="grid min-w-0 gap-4">
        {order && !!material.data?.items.length && (
          <section aria-label="This order has" className="surface-panel overflow-hidden rounded-xl border">
            <h2 className="border-b px-3 py-2.5 text-sm font-semibold">Given To <span className="text-primary">{order.order_no}</span></h2>
            <MaterialTable data={material.data} />
          </section>
        )}
        <section aria-label="Going out today" className="surface-panel overflow-hidden rounded-xl border">
          <h2 className="flex items-center gap-2 border-b px-3 py-2.5 text-sm font-semibold"><HardHat className={cn("h-4 w-4", orange)} aria-hidden /> Going Out Today</h2>
          {going.isLoading ? <LoadingState bare /> : !today.length ? <p className="p-4 text-sm text-muted-foreground">Nobody has a job today. Pick the person and the order yourself.</p> : (
            <ul className="divide-y" data-actions="">
              {today.flatMap((p) => p.today.map((j, at) => {
                const on = person.id === p.id && (!j.order || j.order.id === order?.id);
                return (
                  <li key={`${p.id}-${at}`}>
                    <button type="button" aria-pressed={on} onClick={() => take(p, j.order)} className={cn("block min-h-11 w-full px-3 py-2 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", on && "bg-primary/10")}>
                      <span className="font-semibold">{p.name}</span>
                      <span className="block text-xs text-muted-foreground">{j.order && <span className="font-semibold text-primary">{j.order.order_no} </span>}{j.label}</span>
                    </button>
                  </li>
                );
              }))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
