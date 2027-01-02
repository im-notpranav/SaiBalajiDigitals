import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Boxes, ChevronLeft, ChevronRight, ClipboardCheck, PackagePlus, Pencil, Plus } from "lucide-react";
import { amountIn, MOVE_LABEL, movesQuery, stockQuery, UNITS, type MoveKind, type StockItem } from "@/api/inventory";
import { TableSearch, useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { showDay } from "@/components/petty/bits";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounce } from "@/hooks/use-debounce";
import { useAddLink } from "@/hooks/useLinkParam";
import { rowOpen } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { orange, OrderCell } from "./bits";
import type { StockSearch } from "./search";
import { CountForm, InForm, ItemForm } from "./StockDialogs";

const num = "text-right tabular-nums";
type Show = NonNullable<StockSearch["show"]> | "all";
type Go = (next: Partial<StockSearch>) => void;
export const useGo = (): Go => {
  const navigate = useNavigate();
  return (next) => void navigate({ to: ".", search: ((old: StockSearch) => ({ ...old, ...next })) as never, replace: true, resetScroll: false });
};

/** Every item with what is in stock (owner, 2027-01-02). Its keeper changes it here; the others look. */
export function StockList({ search }: { search: StockSearch }) {
  const go = useGo();
  const { data, error, refetch } = useQuery(stockQuery);
  const [form, setForm] = useState<"item" | "in" | null>(null);
  const [edit, setEdit] = useState<StockItem | null>(null);
  const [count, setCount] = useState<StockItem | null>(null);
  const write = !!data?.can_edit;
  // The link is read once, before the page knows who may write: the form itself waits for that.
  useAddLink("item", true, () => setForm("item"));
  const items = data?.items ?? [];
  const uncosted = (i: StockItem) => i.is_active && data?.sees_cost && i.cost_rate == null;
  const counts = { all: items.filter((i) => i.is_active).length, low: items.filter((i) => i.low).length, uncosted: items.filter(uncosted).length, unused: items.filter((i) => !i.is_active).length };
  const show: Show = search.show ?? "all";
  const t = useTableTools(
    items.filter((i) => (show === "low" ? i.low : show === "uncosted" ? uncosted(i) : show === "unused" ? !i.is_active : i.is_active)),
    { Item: (i) => i.name, "In Stock": { number: (i) => i.in_stock }, Unit: (i) => UNITS.find((u) => u.key === i.unit)?.label ?? "", "Low Mark": { number: (i) => i.low_at } },
    { placeholder: "Search an item" },
  );
  const head = (name: string) => <>{name} {t.filter(name)}</>;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <LoadingState />;
  const views = ([["all", "All Items"], ["low", "Low"], ...(data.sees_cost ? [["uncosted", "No Cost Set"]] : []), ...(counts.unused ? [["unused", "No Longer Used"]] : [])] as [Show, string][]).map(([key, label]) => ({ key, label }));
  const columns = 5 + data.branches.length + (data.sees_cost ? 1 : 0);
  return (
    <div className="grid gap-3">
      {write && (
        <div data-actions="" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <Button data-key="new" className="h-11" onClick={() => setForm("item")}><Plus aria-hidden /> Add Item</Button>
          <Button variant="outline" className={cn("h-11 border-orange-500/60", orange)} onClick={() => setForm("in")}><PackagePlus aria-hidden /> Material In, No Bill</Button>
        </div>
      )}
      <ViewTabs label="Which items" className="w-fit" views={views} counts={counts} value={show} onChange={(v) => go({ show: v === "all" ? undefined : v })} />
      {!items.length ? <EmptyState icon={Boxes} title="No items yet" description="Add what the office keeps: power supplies, LEDs, pipes." /> : (
        <>
          {t.bar}
          <div className="surface-panel overflow-hidden rounded-xl border">
            <ScrollTable label="Stock">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{head("Item")}</TableHead>
                    <TableHead className="text-right">{head("In Stock")}</TableHead>
                    {data.branches.map((b) => <TableHead key={b.id} className="text-right text-primary">{b.name}</TableHead>)}
                    <TableHead className="text-right">{head("Low Mark")}</TableHead>
                    {data.sees_cost && <TableHead className="text-right">Cost Of One</TableHead>}
                    <TableHead>{head("Unit")}</TableHead>
                    <TableHead><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {t.rows.map((i) => (
                    <TableRow key={i.id} {...rowOpen(() => (write ? setEdit(i) : go({ tab: "moves", item: i.id })))}>
                      <TableCell className="min-w-40 font-medium">{i.name}</TableCell>
                      <TableCell className={cn(num, "whitespace-nowrap text-base font-bold", i.low ? orange : "text-primary")}>
                        {i.low && <AlertTriangle className="mr-1 inline h-4 w-4" aria-label="Low" />}{amountIn(i.in_stock, i.unit)}
                      </TableCell>
                      {data.branches.map((b) => <TableCell key={b.id} className={num}>{(i.by_branch.find((x) => x.branch_id === b.id)?.qty ?? 0).toLocaleString("en-IN")}</TableCell>)}
                      <TableCell className={num}>{i.low_at?.toLocaleString("en-IN")}</TableCell>
                      {data.sees_cost && <TableCell className={cn(num, "font-semibold")}>{i.cost_rate == null ? <span className={orange}>Not set</span> : inr(i.cost_rate)}</TableCell>}
                      <TableCell>{UNITS.find((u) => u.key === i.unit)?.label}</TableCell>
                      <TableCell>
                        <div data-actions="" className="flex justify-end gap-1">
                          {write && i.is_active && <Button size="sm" variant="outline" className="h-9" onClick={() => setCount(i)}><ClipboardCheck aria-hidden /> Count</Button>}
                          {write && <Button size="icon" variant="ghost" className="h-9 w-9" aria-label={`Change ${i.name}`} onClick={() => setEdit(i)}><Pencil aria-hidden /></Button>}
                          <Button size="sm" variant="ghost" className="h-9 text-primary" onClick={() => go({ tab: "moves", item: i.id })}>In And Out</Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {!t.rows.length && <TableRow><TableCell colSpan={columns} className="p-8 text-center text-muted-foreground">{t.narrowed ? "Nothing matches. Clear the search or a filter." : show === "low" ? "Nothing is low." : "Nothing here."}</TableCell></TableRow>}
                </TableBody>
              </Table>
            </ScrollTable>
          </div>
        </>
      )}
      {form === "item" && write && <ItemForm stock={data} onClose={() => setForm(null)} />}
      {form === "in" && <InForm stock={data} onClose={() => setForm(null)} />}
      {edit && <ItemForm key={edit.id} stock={data} item={edit} onClose={() => setEdit(null)} />}
      {count && <CountForm stock={data} item={count} onClose={() => setCount(null)} />}
    </div>
  );
}

const KINDS = [{ key: "all", label: "Everything" }, ...(Object.keys(MOVE_LABEL) as MoveKind[]).map((key) => ({ key, label: MOVE_LABEL[key] }))] as { key: MoveKind | "all"; label: string }[];

/** Everything that came in, went out or was corrected, the latest first. */
export function StockMoves({ search }: { search: StockSearch }) {
  const go = useGo();
  const [text, setText] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebounce(text.trim(), 300);
  const [kind, setKind] = useState<MoveKind | "all">("all");
  const { data: stock } = useQuery(stockQuery);
  const { data, error, refetch, isFetching } = useQuery({ ...movesQuery({ item_id: search.item, kind: kind === "all" ? undefined : kind, q: q || undefined, page }), placeholderData: (old) => old });
  const item = stock?.items.find((i) => i.id === search.item);
  const first = <T,>(set: (v: T) => void) => (v: T) => {
    setPage(1);
    set(v);
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <TableSearch value={text} onChange={first(setText)} placeholder="Search item, order, person or bill" />
        {search.item && <Button variant="outline" className="h-9" onClick={() => { setPage(1); go({ item: undefined }); }}>{item?.name ?? "One item"}: Show All</Button>}
      </div>
      <ViewTabs label="What happened" className="w-fit" views={KINDS} value={kind} onChange={first(setKind)} />
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data ? <LoadingState /> : !data.rows.length ? <EmptyState icon={Boxes} title="Nothing here" description="What comes in and goes out shows here." /> : (
        <div className={cn("surface-panel overflow-hidden rounded-xl border transition-opacity", isFetching && "opacity-70")}>
          <ScrollTable label="Stock in and out">
            <Table>
              <TableHeader><TableRow>{["Date", "Item", "What"].map((h) => <TableHead key={h}>{h}</TableHead>)}<TableHead className="text-right">Quantity</TableHead>{["Order Or Bill", "Person", "Note", "Entered By"].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
              <TableBody>
                {data.rows.map((m) => {
                  const out = m.kind === "OUT" || m.total < 0;
                  return (
                    <TableRow key={m.id}>
                      <TableCell className="whitespace-nowrap">{showDay(m.day)}</TableCell>
                      <TableCell className="min-w-36 font-medium">{m.item.name}</TableCell>
                      <TableCell className="whitespace-nowrap">{MOVE_LABEL[m.kind]}</TableCell>
                      <TableCell className={cn(num, "whitespace-nowrap font-bold", out ? orange : "text-primary")}>{out ? "−" : "+"}{amountIn(Math.abs(m.total), m.item.unit)}{m.size !== 1 && <span className="block text-xs font-normal text-muted-foreground">{m.qty} × {m.size}</span>}</TableCell>
                      <TableCell className="min-w-36">{m.order ? <OrderCell order={m.order} /> : m.bill ? <>{m.bill.supplier}, Bill <span className="as-typed">{m.bill.bill_no}</span></> : "–"}</TableCell>
                      <TableCell>{m.taken_by_name}</TableCell>
                      <TableCell className="min-w-32">{m.note}</TableCell>
                      <TableCell className="whitespace-nowrap">{m.by}{m.branch && !!stock?.branches.length && <span className="block text-xs font-semibold text-primary">{m.branch}</span>}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </ScrollTable>
          {data.pages > 1 && (
            <div data-actions="" className="flex items-center justify-between gap-2 border-t p-2 text-sm">
              <Button variant="outline" size="sm" className="h-9" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft aria-hidden /> Newer</Button>
              <span className="tabular-nums text-muted-foreground">{page} of {data.pages}</span>
              <Button variant="outline" size="sm" className="h-9" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Older <ChevronRight aria-hidden /></Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
