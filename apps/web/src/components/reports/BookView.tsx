import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { setPaymentAudit, type Book, type BookCol, type BookRow, type RegisterName } from "@/api/registers";
import { ClientName } from "@/components/common/ClientName";
import type { ColumnValues } from "@/components/common/ColumnFilter";
import { Button } from "@/components/ui/button";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { isCentred } from "@/lib/centred";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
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
  copy: { Received: "green", Yes: "green", Pending: "orange", "N/A": "grey" },
  grn: { Received: "green", Yes: "green", Pending: "orange", "N/A": "grey" },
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
  // The client gave no PO: the quotation stands in for it, in pale red as on the owner's sheet (2027-01-02).
  if (c.key === "po" && r.quoted) return <span className="rounded bg-[#ffd6d6] px-1.5 py-0.5 text-[#b00000]">{v}</span>;
  // A payment address is shown just as it was typed.
  if (c.key === "upi") return <span className="as-typed break-all">{v}</span>;
  const tone = TAGS[c.key]?.[String(v)];
  return tone ? <Tag tone={tone}>{v}</Tag> : <span className={first && !isCentred(c.head) ? "font-medium" : undefined}>{v}</span>;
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
      // RegisterTable itself puts order numbers, sizes, quantities and the like in the middle.
      align: top.kind === "money" || top.kind === "num" ? "right" : top.kind === "age" || top.kind === "pct" ? "center" : undefined,
      tone: top.kind === "money" ? "money" : top.key === "order_no" ? "key" : undefined,
      cell: (r) => (
        <>
          {shown(top, r, bands, true) ?? <span className="text-muted-foreground">—</span>}
          {mine.slice(1).map((c) => {
            const v = shown(c, r, bands, false);
            return v && <Sub key={c.key} className={isCentred(c.head) ? "font-bold @4xl:text-center" : undefined}>{label(c)}{v}</Sub>;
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

const NOUN: Partial<Record<RegisterName, [simple: string, detailed: string]>> = { receivables: ["invoice", "invoice"], expenses: ["payment", "payment"], printing: ["order printed", "line"], targets: ["CSM", "month"], review: ["CSM", "client"], taxinvoices: ["bill", "bill"], papers: ["bill", "bill"] };
/** Rows about a CSM, with no order behind them. */
const ABOUT_CSM: RegisterName[] = ["targets", "review"];

export function BookView({ name, simple, data, isSuper }: { name: RegisterName; simple: boolean; data: Book; isSuper: boolean }) {
  const { cols, rows, stack, bands, empty } = data.view;
  // Money to chase reads oldest first; the registers open on the latest, with the numbers they have in Excel.
  const chase = name === "unbilled" || name === "receivables" || name === "papers";
  const people = ABOUT_CSM.includes(name);
  const list = chase || people ? rows : [...rows].reverse();
  const noun = NOUN[name]?.[simple ? 0 : 1] ?? (simple ? "order" : "line");
  // An opened row reads the order's lines from the admins' own address, which a CSM and the Accountant have not.
  const role = useAuth().user?.role;
  const opens = name !== "expenses" && !people && (role === "ADMIN" || isOverseer(role));
  if (name === "review" && simple) return <ReviewSheet data={data} />;
  return (
    <div className="grid gap-4">
      <Cards data={data} />
      <TablePanel title={plural(rows.length, noun, noun === "order printed" ? "orders printed" : undefined)} description={people ? undefined : `${name === "papers" ? "CSM by CSM, the oldest first." : chase ? "The oldest first." : "The latest first."}${!opens ? "" : " Press a row to see the order's line items and bills."}`}>
        <RegisterTable
          rows={list}
          rowKey={(r) => String(r.sno)}
          search={people ? "CSM or client" : noun === "bill" ? "Invoice, order, client, CSM" : "Order, client, CSM"}
          yellow={name === "taxinvoices"}
          empty={empty}
          detail={!opens ? undefined : (r) => <OrderDetails id={Number(r.order_id)} />}
          filters={bookFilters(cols)}
          columns={bookColumns(cols, stack, bands, name === "expenses" && isSuper)}
        />
      </TablePanel>
    </div>
  );
}

/**
 * The owner's "Admin Review Meeting" sheet (2027-01-02): his 13 columns in his order and words, the
 * totals, and under them what the meeting goes through. Every other figure is in the detailed view.
 */
function ReviewSheet({ data }: { data: Book }) {
  const { cols, rows, stack, bands, empty } = data.view;
  return (
    <div className="grid gap-4">
      <TablePanel title={data.heading ?? "CSM Monthly Review"}>
        <RegisterTable
          rows={rows}
          rowKey={(r) => String(r.csm)}
          search="CSM or client"
          empty={empty}
          // Thirteen columns leave no room for a filter in each; the search looks through the clients too.
          filters={{ "Admin Name": (r) => String(r.csm) }}
          more={(r) => `${r.oldest_text} ${r.pending_text}`}
          min={1320}
          columns={bookColumns(cols, stack, bands).map((c, i) => {
            const col = cols[i]!;
            return { ...c, tone: col.key === "csm" ? "key" : c.tone, cell: (r: BookRow) => (col.sum && !r[col.key] && col.key !== "copies" ? "-" : col.key === "csm" ? <span className="font-bold">{r.csm}</span> : c.cell(r)) };
          })}
        />
      </TablePanel>
      <div className="grid gap-4 md:grid-cols-2">
        {([["Meeting Points", data.points], ["Take Printout", data.printouts]] as const).map(([title, list]) => (
          <Panel key={title} title={title}>
            <ol className="list-decimal space-y-1.5 pl-6 text-[15px] marker:font-bold marker:text-[#1557c4]">{list?.map((p) => <li key={p}>{p}</li>)}</ol>
          </Panel>
        ))}
      </div>
    </div>
  );
}

/** Lines that a press has opened: they come into view, and the keyboard goes on from there. */
export function Opened({ at, children }: { at: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "start" });
  }, [at]);
  return <div ref={ref} tabIndex={-1} className="scroll-mt-20 outline-none">{children}</div>;
}

const SUM_LABEL: Record<string, string> = { qty: "qty", sft: "sft", spent: "expenses", balance: "balance", cost: "production cost" };

/** What each name adds up to: the sheets of totals in the Excel file. With `opens`, a press on a name shows the lines behind it. */
export function BookTotals({ data, opens }: { data: Book; opens?: { noun: string; yellow?: boolean } }) {
  const [pick, setPick] = useState<{ title: string; key: string; name: string } | null>(null);
  const { cols, rows, stack, bands } = data.view;
  // The totals take two spellings of a name as one, so the lines behind them do too.
  const behind = pick ? rows.filter((r) => String(r[pick.key] ?? "").toLowerCase() === pick.name.toLowerCase()) : [];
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
            <Panel key={g.title} title={g.title} description={opens && g.key ? `Press a name to see its ${opens.noun}s.` : undefined}>
              <div className="max-h-96 overflow-y-auto overflow-x-hidden px-1.5">
                <BarList
                  color={n % 2 ? BLUE : ORANGE}
                  format={money ? rs : (v) => `${num(v)} sft`}
                  rows={(g.key === "date" ? [...g.rows].reverse() : g.rows).map((r) => ({
                    label: g.key === "date" ? day(r.name) : r.name,
                    value: r.sums[0]!,
                    on: !!pick && pick.title === g.title && pick.name === r.name,
                    onClick: opens && g.key ? () => setPick(pick?.title === g.title && pick.name === r.name ? null : { title: g.title, key: g.key!, name: r.name }) : undefined,
                    sub: [plural(r.lines, g.each ? g.each.toLowerCase().replace(/s$/, "") : g.sums.includes("spent") ? "payment" : "line"), ...g.sums.slice(1).map((s, i) => `${heads.get(s) ?? SUM_LABEL[s] ?? s} ${["sft", "qty"].includes(s) ? num(r.sums[i + 1]!) : rs(r.sums[i + 1]!)}`)].join(", "),
                  }))}
                />
              </div>
            </Panel>
          );
        })}
      </div>
      {opens && pick && (
        <Opened at={`${pick.title}|${pick.name}`}>
          <TablePanel title={plural(behind.length, opens.noun)} picked={pick.name} onClear={() => setPick(null)}>
            <RegisterTable key={`${pick.title}|${pick.name}`} rows={behind} rowKey={(r) => String(r.sno)} search="Order, client, CSM" yellow={opens.yellow} filters={bookFilters(cols)} columns={bookColumns(cols, stack, bands)} />
          </TablePanel>
        </Opened>
      )}
    </div>
  );
}
