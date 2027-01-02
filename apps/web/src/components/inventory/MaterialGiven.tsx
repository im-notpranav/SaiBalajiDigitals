import { useQuery } from "@tanstack/react-query";
import { PackageOpen } from "lucide-react";
import { amountIn, materialQuery, type OrderMaterial } from "@/api/inventory";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { showDay } from "@/components/petty/bits";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { orange } from "./bits";

const num = "whitespace-nowrap text-right tabular-nums";

/** What an order was given, what came back and what it used. The amount is there for the Admin alone. */
export function MaterialTable({ data }: { data: OrderMaterial }) {
  const unpriced = data.items.some((i) => i.amount === null);
  return (
    <>
      <ScrollTable label="Material given">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              {["Given", "Came Back", "Used", ...(data.sees_cost ? ["Amount"] : [])].map((h) => <TableHead key={h} className="text-right">{h}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((i) => (
              <TableRow key={i.item_id}>
                <TableCell className="min-w-32 font-medium">{i.name}</TableCell>
                <TableCell className={num}>{amountIn(i.given, i.unit)}</TableCell>
                <TableCell className={num}>{i.returned ? amountIn(i.returned, i.unit) : "–"}</TableCell>
                <TableCell className={cn(num, "font-bold text-primary")}>{amountIn(i.left, i.unit)}</TableCell>
                {data.sees_cost && <TableCell className={cn(num, "font-semibold")}>{i.amount == null ? <span className={orange}>Cost not set</span> : inr(i.amount)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ScrollTable>
      {unpriced && <p className={cn("border-t px-3 py-2 text-xs", orange)}>Set the cost of these items under Stock, so the order counts them.</p>}
      <details className="border-t text-sm">
        <summary className="cursor-pointer px-3 py-2.5 font-medium text-primary">Who Took It, And When</summary>
        <ul className="divide-y border-t">
          {data.moves.map((m) => (
            <li key={m.id} className="flex flex-wrap justify-between gap-x-3 px-3 py-2">
              <span><span className={cn("font-semibold", m.kind === "OUT" ? orange : "text-primary")}>{m.kind === "OUT" ? "Given" : "Came back"}</span> {m.item}, {amountIn(m.total, m.unit)}{m.person && `, ${m.person}`}</span>
              <span className="text-xs text-muted-foreground">{showDay(m.day)}{m.by && `, by ${m.by}`}{m.note && `. ${m.note}`}</span>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

/** On the order page of the Admin (owner, 2027-01-02). Nothing shows until something was given. */
export function MaterialGiven({ orderId }: { orderId: number }) {
  const { data } = useQuery(materialQuery(orderId));
  if (!data?.items.length) return null;
  return (
    <section aria-label="Material given" className="surface-panel overflow-hidden rounded-xl border">
      <h2 className="flex items-center gap-2 border-b px-4 py-3 text-sm font-semibold"><PackageOpen className="h-4 w-4 text-primary" aria-hidden /> Material Given</h2>
      <MaterialTable data={data} />
    </section>
  );
}
