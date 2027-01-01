import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { setPaymentAudit, type Book, type BookCol, type BookRow, type RegisterName } from "@/api/registers";
import { ClientName } from "@/components/common/ClientName";
import type { ColumnValues } from "@/components/common/ColumnFilter";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { BarList, Panel } from "./parts";
import { BLUE, day, days, Figures, num, ORANGE, OrderNo, plural, Rs, rs, Sub, TablePanel, Tag, type Tone } from "./register-parts";
import { RegisterTable, type RegisterColumn } from "./RegisterTable";
import { OrderDetails } from "./registers";

/**
 * A report in the owner's Excel format (owner, 2026-12-30), simple or detailed. The API names the
 * columns, so the page and the Excel file always have the same ones. In the detailed view up to three
 * columns stand one above the other, which keeps all of them on the page without a sideways scroll.
 */

const TAGS: Record<string, Record<string, Tone>> = {
  billing: { Done: "green", "Part Billed": "orange", Pending: "blue", Cancelled: "grey" },
  status: { Closed: "green", Pending: "orange" },
  state: { Open: "blue", Closed: "green", Cancelled: "grey" },
  audit: { OK: "green", "Not Audited": "orange" },
  tag: { "Fully Free": "strong", "Part Free": "orange" },
  closed_as: { "Paid In Full": "green", "Free Of Cost Work": "orange", Cancelled: "grey" },
  decision: { Paid: "green", Eligible: "blue", "Not Decided": "orange", "Not Eligible": "grey", "Below Target": "grey" },
  bracket: { "0–30": "blue", "31–60": "orange", "Above 60": "strong" },
};
export const ageTone = (n: number, bands: number[]): Tone => (n >= (bands[2] ?? Infinity) ? "strong" : n >= (bands[1] ?? Infinity) ? "orange" : bands[0] === 0 ? "green" : n >= (bands[0] ?? Infinity) ? "orange" : "blue");

function AuditButton({ row }: { row: BookRow }) {
  const qc = useQueryClient();
  const ok = row.audit === "OK";
  const run = useMutation({
    mutationFn: () => setPaymentAudit(Number(row.request_id), !ok),
    onSuccess: () => {
      toast.success(ok ? "Audit tick taken off" : "Marked as audited");
      return qc.invalidateQueries({ queryKey: ["register", "expenses"] });
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <Button
      size="sm"
      variant={ok ? "ghost" : "outline"}
      className="mt-1 h-8 px-2"
      disabled={run.isPending}
      aria-label={ok ? `Take the audit tick off ${row.person}, ${row.order_no}` : `Mark ${row.person}, ${row.order_no} as audited`}
      onClick={(e) => {
        e.stopPropagation();
        run.mutate();
      }}
    >
      {ok ? <Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden /> : <Check className="mr-1 h-3.5 w-3.5" aria-hidden />} {ok ? "Undo" : "Mark OK"}
    </Button>
  );
}

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const shown = (c: BookCol, r: BookRow, bands: number[], first: boolean): ReactNode => {
  const v = r[c.key];
  if (v == null || v === "") return null;
  if (c.key === "order_no") return r.order_id ? <OrderNo of={r} id={Number(r.order_id)} no={String(v)} /> : <span className="whitespace-nowrap font-bold">{v}</span>;
  if (c.key === "client") return <ClientName name={String(v)} className="font-semibold" />;
  if (c.kind === "money") return <Rs v={Number(v)} strong={first && c.sum} />;
  if (c.kind === "day") return <span className="whitespace-nowrap">{day(String(v))}</span>;
  if (c.kind === "age") return <Tag tone={ageTone(Number(v), bands)}>{days(Number(v))}</Tag>;
  if (c.kind === "pct") return <Tag tone={Number(v) >= 1 ? "green" : Number(v) >= 0.75 ? "blue" : "orange"}>{pct(Number(v))}</Tag>;
  if (c.kind === "num") return <span className="tabular-nums">{num(Number(v))}</span>;
  // A payment address is shown just as it was typed.
  if (c.key === "upi") return <span className="as-typed break-all">{v}</span>;
  const tone = TAGS[c.key]?.[String(v)];
  return tone ? <Tag tone={tone}>{v}</Tag> : <span className={first ? "font-medium" : undefined}>{v}</span>;
};
/** What a figure is, where it stands under another one with no heading beside it. */
const label = (c: BookCol) => (c.key === "sno" ? "S.No " : c.kind === "num" || c.kind === "money" ? `${c.head.replace(/^Size \((\w)\).*/, "$1").replace("Total SFT", "SFT")} ` : "");

/** The page has little room, so a size is not called inches in each heading. */
const headOf = (c: BookCol) => c.head.replace(/^(Size \(\w\)) Inches$/, "$1");

export function bookColumns(cols: BookCol[], stack: Book["view"]["stack"], bands: number[], audit = false): RegisterColumn<BookRow>[] {
  const by = new Map(cols.map((c) => [c.key, c]));
  return stack.map(({ keys, w }) => {
    const mine = keys.map((k) => by.get(k)!);
    const top = mine[0]!;
    const sums = mine.filter((c) => c.sum);
    return {
      heads: mine.map(headOf),
      width: w,
      align: top.kind === "money" || (top.kind === "num" && top.key !== "sno") ? "right" : top.kind === "age" || top.kind === "pct" ? "center" : undefined,
      tone: top.kind === "money" ? "money" : top.key === "order_no" ? "key" : undefined,
      cell: (r) => (
        <>
          {shown(top, r, bands, true) ?? <span className="text-muted-foreground">—</span>}
          {mine.slice(1).map((c) => {
            const v = shown(c, r, bands, false);
            return v && <Sub key={c.key}>{label(c)}{v}</Sub>;
          })}
          {audit && top.key === "audit" && <div><AuditButton row={r} /></div>}
        </>
      ),
      total: sums.length
        ? (rows) => sums.map((c, i) => {
            const n = rows.reduce((s, r) => s + Number(r[c.key] ?? 0), 0);
            return <div key={c.key} className={i ? "text-[13px] font-semibold" : undefined}>{sums.length > 1 && i > 0 ? label(c) : ""}{c.kind === "money" ? rs(n) : num(Math.round(n * 100) / 100)}</div>;
          })
        : undefined,
    };
  });
}
export const bookFilters = (cols: BookCol[]): ColumnValues<BookRow> =>
  Object.fromEntries(
    cols.filter((c) => c.key !== "sno").map((c) => [
      headOf(c),
      c.kind === "day" ? { date: (r: BookRow) => r[c.key] as string | null }
        : c.kind === "text" ? (r: BookRow) => String(r[c.key] ?? "")
          : { number: (r: BookRow) => r[c.key] as number | null, ...(c.kind === "pct" ? { number: (r: BookRow) => (r[c.key] == null ? null : Math.round(Number(r[c.key]) * 1000) / 10) } : {}), ...(c.kind === "money" ? { unit: "₹" as const } : c.kind === "age" ? { unit: "days" as const } : {}) },
    ]),
  );

const Cards = ({ data }: { data: Book }) =>
  data.figures.length > 0 && <Figures items={data.figures.map((f) => ({ label: f.label, value: f.kind === "money" ? rs(f.value) : f.kind === "age" ? days(f.value) : f.kind === "pct" ? pct(f.value) : num(f.value), note: f.note }))} />;

const NOUN: Partial<Record<RegisterName, [simple: string, detailed: string]>> = { receivables: ["invoice", "invoice"], expenses: ["payment", "payment"], printing: ["order printed", "line"], targets: ["CSM", "month"], review: ["CSM", "client"] };
/** Rows about a CSM, with no order behind them. */
const ABOUT_CSM: RegisterName[] = ["targets", "review"];

export function BookView({ name, simple, data, isSuper }: { name: RegisterName; simple: boolean; data: Book; isSuper: boolean }) {
  const { cols, rows, stack, bands, empty } = data.view;
  // Money to chase reads oldest first; the registers open on the latest, with the numbers they have in Excel.
  const chase = name === "unbilled" || name === "receivables";
  const people = ABOUT_CSM.includes(name);
  const list = chase || people ? rows : [...rows].reverse();
  const noun = NOUN[name]?.[simple ? 0 : 1] ?? (simple ? "order" : "line");
  return (
    <div className="grid gap-4">
      <Cards data={data} />
      <TablePanel title={plural(rows.length, noun, noun === "order printed" ? "orders printed" : undefined)} description={people ? undefined : `${chase ? "The oldest first." : "The latest first."}${name === "expenses" ? "" : " Press a row to see the order's line items and bills."}`}>
        <RegisterTable
          rows={list}
          rowKey={(r) => String(r.sno)}
          search={people ? "CSM or client" : "Order, client, CSM"}
          empty={empty}
          detail={name === "expenses" || people ? undefined : (r) => <OrderDetails id={Number(r.order_id)} />}
          filters={bookFilters(cols)}
          columns={bookColumns(cols, stack, bands, name === "expenses" && isSuper)}
        />
      </TablePanel>
    </div>
  );
}

const SUM_LABEL: Record<string, string> = { qty: "qty", sft: "sft", spent: "expenses", balance: "balance", cost: "production cost" };

/** What each name adds up to: the sheets of totals in the Excel file. */
export function BookTotals({ data }: { data: Book }) {
  return (
    <div className="grid gap-4">
      <Cards data={data} />
      {data.banks && (
        <Panel title="Bank Balance" description="What is in each account, as last entered and moved by payments since.">
          <RegisterTable
            rows={data.banks}
            rowKey={(b) => b.sno}
            search="Bank"
            empty="No bank account yet."
            filters={{ Name: (b) => b.name, "Bank Name": (b) => b.bank }}
            columns={[
              { heads: ["Name"], width: 20, tone: "key", cell: (b) => <span className="font-bold">{b.name}</span> },
              { heads: ["Bank Name"], width: 20, cell: (b) => b.bank },
              { heads: ["Account Name"], width: 25, cell: (b) => b.account },
              { heads: ["Balance Entered On"], width: 15, cell: (b) => day(b.as_of) },
              { heads: ["Bank Balance"], width: 20, align: "right", tone: "money", cell: (b) => (b.balance == null ? "Not entered" : <Rs v={b.balance} strong />), total: (xs) => rs(xs.reduce((n, b) => n + (b.balance ?? 0), 0)) },
            ]}
          />
        </Panel>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        {data.groups.map((g, n) => {
          const heads = new Map(g.cols?.map((c) => [c.key, c.head.toLowerCase()]));
          const money = !["sft", "qty"].includes(g.sums[0]!);
          return (
            <Panel key={g.title} title={g.title}>
              <div className="max-h-96 overflow-y-auto pr-1">
                <BarList
                  color={n % 2 ? BLUE : ORANGE}
                  format={money ? rs : (v) => `${num(v)} sft`}
                  rows={(g.key === "date" ? [...g.rows].reverse() : g.rows).map((r) => ({
                    label: g.key === "date" ? day(r.name) : r.name,
                    value: r.sums[0]!,
                    sub: [plural(r.lines, g.each ? g.each.toLowerCase().replace(/s$/, "") : g.sums.includes("spent") ? "payment" : "line"), ...g.sums.slice(1).map((s, i) => `${heads.get(s) ?? SUM_LABEL[s] ?? s} ${["sft", "qty"].includes(s) ? num(r.sums[i + 1]!) : rs(r.sums[i + 1]!)}`)].join(", "),
                  }))}
                />
              </div>
            </Panel>
          );
        })}
      </div>
    </div>
  );
}
