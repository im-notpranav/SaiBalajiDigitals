import { NameText } from "@/components/common/NameText";
import { SumInput } from "@/components/ui/sum-input";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { fetchOrderExpenses, removeLineCost, setLineCost, type OrderExpenses, type OrderProfit } from "@/api/registers";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { showDay } from "@/components/petty/bits";
import { failed, isRate, unit, useCostRefresh } from "@/components/reports/CostDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { OfOrder } from "./OfOrder";

type Line = OrderProfit["lines"][number];
const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const plural = (n: number, one: string) => `${num(n)} ${one}${n === 1 ? "" : "s"}`;

/**
 * What was spent on an order, and how its work divides: billed, reprint, free of cost and so on
 * (owner, 2026-12-29). The server sends the production cost and the profit to the Super Admin only,
 * who may also type another cost for one line here.
 */
export function OrderExpensesPanel({ orderId, of }: { orderId: number; /** Names the order in the heading. */ of: { order_no: string; client_name?: string | null; cash_name?: string | null } }) {
  // Under the order's own key, so any change to the order refreshes it. Not kept once it is closed.
  const { data, error, refetch } = useQuery({ queryKey: ["order", String(orderId), "expenses"], queryFn: () => fetchOrderExpenses(orderId), gcTime: 0 });
  const [editing, setEditing] = useState<Line | null>(null);
  // The company's general expense orders have no client work to divide.
  if ((error as { response?: { status?: number } } | null)?.response?.status === 404) return null;
  return (
    <section className="surface-panel min-w-0 p-3 sm:p-4" aria-labelledby="order-expenses">
      <h2 id="order-expenses" className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">Expenses on this order<OfOrder orderNo={of.order_no} client={of.client_name} person={of.cash_name} /></h2>
      {error ? (
        <ErrorState bare error={error} onRetry={() => refetch()} />
      ) : !data ? (
        <LoadingState bare label="Loading the expenses…" />
      ) : (
        <div className="grid gap-4">
          <Totals data={data} />
          <Division rows={data.division} full={!!data.profit} />
          {data.by_expense.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-sm font-semibold">Payments by kind</h3>
              <ul className="flex flex-wrap gap-2 text-sm">
                {data.by_expense.map((e) => (
                  <li key={e.what} className="rounded-lg border px-3 py-1.5">
                    {e.what || "Other"} <b className="ml-1 tabular-nums">{inr(e.amount)}</b>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Others data={data} />
          {data.profit && <LineCosts lines={data.profit.lines} onEdit={setEditing} />}
        </div>
      )}
      {editing && <LineCostDialog line={editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

function Totals({ data }: { data: OrderExpenses }) {
  const row = data.profit?.row;
  const lost = (row?.profit ?? 0) < 0;
  const items: { label: string; value: string; note?: string; tone?: "blue" | "orange" }[] = row
    ? [
        { label: "Income before tax", value: inr(row.income), note: row.write_off ? `${inr(row.write_off)} written off` : undefined },
        { label: "Cost to make", value: inr(row.production), note: row.missing.length ? `Not typed yet: ${row.missing.join(", ")}` : undefined },
        { label: "Payments made", value: inr(data.paid), note: data.expected ? `${inr(data.expected)} more approved, not paid` : undefined },
        row.profit == null
          ? { label: "Profit or loss", value: "Cost missing", note: "Type the missing cost below" }
          : { label: lost ? "Loss" : "Profit", value: inr(Math.abs(row.profit)), note: row.margin == null ? undefined : `${Math.abs(row.margin)}% of the income`, tone: lost ? "orange" : "blue" },
      ]
    : [
        { label: "Payments made", value: inr(data.paid) },
        { label: "Approved, not paid yet", value: inr(data.expected) },
      ];
  return (
    <dl className={cn("grid grid-cols-2 gap-2", row && "lg:grid-cols-4")}>
      {items.map((i) => (
        <div key={i.label} className={cn("min-w-0 rounded-xl border p-3", i.tone === "blue" && "border-[#1d6ff2]/50 bg-[#1d6ff2]/10", i.tone === "orange" && "border-[#ff7a00]/50 bg-[#ff7a00]/10")}>
          <dt className="text-sm text-muted-foreground">{i.label}</dt>
          <dd className={cn("mt-0.5 text-lg font-bold tabular-nums", i.tone === "blue" && "text-[#1557c4] dark:text-[#7db1ff]", i.tone === "orange" && "text-[#c24e00] dark:text-[#ffa04d]")}>{i.value}</dd>
          {i.note && <dd className="mt-0.5 text-xs text-muted-foreground">{i.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Purchase bills, material given and petty cash on the order (owner, 2027-01-02). */
function Others({ data }: { data: OrderExpenses }) {
  if (!data.others.length && !data.unpriced.length) return null;
  return (
    <div>
      <h3 className="mb-1.5 text-sm font-semibold">Purchases, material and petty cash</h3>
      {data.others.length > 0 && (
        <ul className="divide-y rounded-xl border text-sm">
          {data.others.map((c) => (
            <li key={c.key} className="flex justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="font-medium">{c.what}</p>
                <p className="text-xs text-muted-foreground">{[c.label, c.detail, showDay(c.on)].filter(Boolean).join(", ")}</p>
                {c.twice && (
                  <p className="text-xs font-medium text-[#c24e00] dark:text-[#ffa04d]">
                    May be counted twice: {c.twice.kind === "petty" ? "petty cash" : "a payment request"} of {c.twice.who} on {showDay(c.twice.on)} has the same amount.{" "}
                    <Link to="/stock" search={{ tab: "purchases", bill: c.bill_id }} className="whitespace-nowrap font-semibold text-primary underline underline-offset-2">Open The Bill To Link It</Link>
                  </p>
                )}
              </div>
              <span className="shrink-0 font-semibold tabular-nums">{inr(c.amount)}</span>
            </li>
          ))}
          <li className="flex justify-between gap-3 bg-[#1d6ff2]/10 px-3 py-2 font-bold"><span>With the payments</span><span className="tabular-nums">{inr(data.total)}</span></li>
        </ul>
      )}
      {data.unpriced.length > 0 && <p className="mt-1.5 text-xs font-medium text-[#c24e00] dark:text-[#ffa04d]">Not counted until their cost is set under Stock: {data.unpriced.join(", ")}</p>}
    </div>
  );
}

function Division({ rows, full }: { rows: OrderExpenses["division"]; full: boolean }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">No line items on this order.</p>;
  return (
    <div>
      <h3 className="mb-1.5 text-sm font-semibold">How the work divides</h3>
      <Table>
        <TableHeader>
          <TableRow className="[&>th]:h-9 [&>th]:px-2">
            <TableHead className="whitespace-nowrap">Kind of work</TableHead>
            <TableHead className="text-right">Lines</TableHead>
            <TableHead className="text-right">Qty</TableHead>
            <TableHead className="text-right">Sft</TableHead>
            <TableHead className="text-right">Billed</TableHead>
            <TableHead className="whitespace-nowrap text-right">Not billed</TableHead>
            {full && <TableHead className="whitespace-nowrap text-right">Cost to make</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.kind} className="tabular-nums [&>td]:px-2 [&>td]:py-2">
              <TableCell className="whitespace-nowrap font-medium">
                <span aria-hidden className={cn("mr-2 inline-block h-2.5 w-2.5 rounded-full", r.billed ? "bg-[#1d6ff2]" : "bg-[#ff7a00]")} />
                {r.billed ? "Billed work" : r.kind}
              </TableCell>
              <TableCell className="text-right">{r.lines}</TableCell>
              <TableCell className="text-right">{num(r.qty)}</TableCell>
              <TableCell className="text-right">{num(r.sft)}</TableCell>
              <TableCell className="text-right">{r.billed ? inr(r.worth) : "—"}</TableCell>
              <TableCell className="text-right">{r.billed ? "—" : inr(r.worth)}</TableCell>
              {full && <TableCell className="text-right font-semibold">{r.cost == null ? "Cost missing" : inr(r.cost)}</TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function LineCosts({ lines, onEdit }: { lines: Line[]; onEdit: (l: Line) => void }) {
  if (!lines.length) return null;
  return (
    <div>
      <h3 className="text-sm font-semibold">Production cost of each line</h3>
      <p className="mb-1.5 text-xs text-muted-foreground">Only you see this. A cost typed here counts for this order alone.</p>
      <ul className="max-h-96 divide-y overflow-y-auto rounded-xl border text-sm">
        {lines.map((l) => (
          <li key={l.id} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                <NameText>{l.media}</NameText>
                {l.kind !== "Normal" && <span className="ml-2 rounded-md bg-[#ff7a00]/15 px-1.5 py-0.5 text-xs font-semibold text-[#a84300] dark:text-[#ffb870]">{l.kind}</span>}
              </p>
              <p className="text-xs tabular-nums text-muted-foreground">
                {l.cost?.from_stock ? "From stock, counted as material given" : l.cost?.share ? `${l.cost.share}% of its amount` : l.cost ? `${l.cost.per_piece ? plural(l.qty, "piece") : `${num(l.sft)} sft`} at ₹${num(l.cost.rate)}` : "Cost not typed yet"}
                {l.own && ", typed for this order"}
                {l.cost?.standard_used && ". Standard rate used"}
              </p>
            </div>
            <span className="shrink-0 font-semibold tabular-nums">{l.cost ? inr(l.cost.cost) : "—"}</span>
            <Button size="sm" variant="outline" onClick={() => onEdit(l)} aria-label={`${l.cost ? "Change" : "Type"} the production cost of ${l.media}`}>
              <Pencil className="h-3.5 w-3.5 sm:mr-1.5" aria-hidden /> <span className="hidden sm:inline">{l.cost ? "Change" : "Add cost"}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LineCostDialog({ line, onClose }: { line: Line; onClose: () => void }) {
  const refresh = useCostRefresh();
  const [rate, setRate] = useState(line.cost ? String(line.cost.rate) : "");
  // A line with no size can only be costed by the piece.
  const [piece, setPiece] = useState(!line.sft || (line.cost ?? line.usual)?.per_piece === true);
  const done = async (text: string) => {
    await refresh();
    toast.success(text);
    onClose();
  };
  const save = useMutation({ mutationFn: () => setLineCost(line.id, { rate: Number(rate), per_piece: piece }), onSuccess: () => done("Cost saved for this order"), onError: failed });
  const usual = useMutation({ mutationFn: () => removeLineCost(line.id), onSuccess: () => done("Back to the usual cost"), onError: failed });
  const busy = save.isPending || usual.isPending;
  const total = isRate(rate) ? Number(rate) * (piece ? line.qty : line.sft) : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Production cost of <NameText>{line.media}</NameText></DialogTitle>
          <DialogDescription>
            For this line of this order only. {line.usual ? `The usual cost is ₹${num(line.usual.rate)} per ${unit(line.usual.per_piece)}${line.usual.standard_used ? ", its standard rate" : ""}.` : "This line item has no usual cost yet."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (isRate(rate) && !busy) save.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="line-cost">Cost (₹ per {unit(piece)})</Label>
            <SumInput id="line-cost" value={rate} onValue={setRate} autoFocus />
          </div>
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-1.5 text-sm font-medium">Counted by</legend>
            {[false, true].map((p) => (
              <label key={String(p)} className="inline-flex items-center gap-2">
                <input type="radio" name="line-cost-unit" checked={piece === p} disabled={!p && !line.sft} onChange={() => setPiece(p)} />
                {p ? `Piece (${num(line.qty)})` : `Sq ft (${num(line.sft)})`}
              </label>
            ))}
          </fieldset>
          <p className="text-sm">{Number(rate) === 2 ? "A cost of 2 counts 70% of the line's amount." : <>Cost of the line: <b className="tabular-nums">{total == null ? "—" : inr(total)}</b></>}</p>
          <DialogFooter className="gap-2">
            {line.own && (
              <Button type="button" variant="outline" className="sm:mr-auto" disabled={busy} onClick={() => usual.mutate()}>Use the usual cost</Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!isRate(rate) || busy}>Save the cost</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
