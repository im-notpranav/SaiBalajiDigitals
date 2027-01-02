import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { fetchOrderProfit, type ProfitAndLoss, type ProfitGroup, type ProfitRow } from "@/api/registers";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BarList, Panel } from "./parts";
import { TrendChart } from "./TrendChart";
import { RegisterTable, type RegisterColumn } from "./RegisterTable";
import { BLUE, Cases, day, Figures, Hero, num, ORANGE, OrderNo, plural, Rs, rs, Sub, TablePanel, Tag, Who } from "./register-parts";

/** Profit & Loss, for the Super Admin alone (owner, 2026-12-28). */

interface Step {
  label: string;
  amount: number;
  /** A subtotal is drawn from zero; a cost hangs from where the last step ended. */
  total?: boolean;
}
function Waterfall({ steps }: { steps: Step[] }) {
  let at = 0;
  const bars = steps.map((s) => {
    const from = s.total ? 0 : at;
    const to = s.total ? s.amount : at - s.amount;
    at = to;
    return { ...s, lo: Math.min(from, to), hi: Math.max(from, to) };
  });
  const min = Math.min(0, ...bars.map((b) => b.lo));
  const span = Math.max(1, ...bars.map((b) => b.hi)) - min;
  return (
    <ol className="grid gap-1.5">
      {bars.map((b) => (
        <li key={b.label} className={cn("grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-md px-1 py-1 text-[15px] sm:grid-cols-[11rem_1fr_8.5rem]", b.total && "bg-muted/60 font-bold")}>
          <span>{b.label}</span>
          <span className="relative order-3 col-span-2 h-6 sm:order-none sm:col-span-1" aria-hidden>
            <span className="absolute inset-y-0 rounded" style={{ left: `${((b.lo - min) / span) * 100}%`, width: `${Math.max(0.4, ((b.hi - b.lo) / span) * 100)}%`, background: b.total && b.amount >= 0 ? BLUE : ORANGE }} />
          </span>
          <span className="text-right tabular-nums">
            {b.total ? "" : "− "}
            {rs(b.amount)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** What a profit is, in words as well as colour. */
const Result = ({ r }: { r: ProfitRow }) =>
  r.profit == null ? (
    <>
      <Tag tone="grey">Cost missing</Tag>
      <Sub>{r.missing.join(", ")}</Sub>
    </>
  ) : (
    <>
      <Rs v={r.profit} strong tone={r.profit < 0 ? "bad" : "good"} />
      <Sub>
        {r.profit < 0 ? "Loss" : "Profit"}
        {r.margin != null && `, ${Math.abs(r.margin)}%`}
      </Sub>
    </>
  );

function OrderDetails({ id }: { id: number }) {
  const { data, error, refetch } = useQuery({ queryKey: ["profit-order", id], queryFn: () => fetchOrderProfit(id), gcTime: 0 });
  if (error) return <ErrorState bare error={error} onRetry={() => refetch()} />;
  if (!data) return <LoadingState bare label="Loading the costs…" />;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div>
        <h4 className="mb-2 font-semibold">Line items</h4>
        <ul className="grid gap-2">
          {data.lines.map((l) => (
            <li key={l.id} className="rounded-lg border bg-card px-3 py-2">
              <div className="flex justify-between gap-3">
                <span className="font-semibold"><NameText>{l.media}</NameText></span>
                {l.kind !== "Normal" && <Tag tone="orange">{l.kind}</Tag>}
              </div>
              <p className="text-sm tabular-nums text-muted-foreground">
                {l.cost?.from_stock ? "From stock, counted as material given" : l.cost?.share ? `${l.cost.share}% of its amount` : l.cost ? `${l.cost.per_piece ? plural(l.qty, "piece") : `${num(l.sft)} sft`} at a cost of ₹${num(l.cost.rate)}${l.cost.standard_used ? ". Standard rate used" : ""}` : "Its production cost is not typed yet"}
              </p>
              <p className="mt-1 text-sm tabular-nums">
                Income {rs(l.income)}
                {l.cost && (
                  <>
                    , cost {rs(l.cost.cost)}, <b>{l.income < l.cost.cost ? `loss ${rs(l.cost.cost - l.income)}` : `profit ${rs(l.income - l.cost.cost)}`}</b>
                  </>
                )}
              </p>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h4 className="mb-2 font-semibold">Payment requests</h4>
        {data.payments.length === 0 && <p className="text-sm text-muted-foreground">None on this order.</p>}
        <ul className="grid gap-2">
          {data.payments.map((p) => (
            <li key={p.id} className="flex justify-between gap-3 rounded-lg border bg-card px-3 py-2">
              <div className="min-w-0">
                <p className="font-semibold">{p.to}</p>
                <p className="text-sm text-muted-foreground">{[p.what, p.purpose].filter(Boolean).join(": ")}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-bold tabular-nums">{rs(p.amount)}</p>
                <p className="text-sm text-muted-foreground">{p.paid ? `Paid ${day(p.on)}` : "Expected, not counted"}</p>
              </div>
            </li>
          ))}
        </ul>
        {data.others.length > 0 && (
          <>
            <h4 className="mb-2 mt-4 font-semibold">Purchases, material and petty cash</h4>
            <ul className="grid gap-2">
              {data.others.map((c) => (
                <li key={c.key} className="flex justify-between gap-3 rounded-lg border bg-card px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-semibold">{c.what}</p>
                    <p className="text-sm text-muted-foreground">{c.detail}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-bold tabular-nums">{rs(c.amount)}</p>
                    <p className="text-sm text-muted-foreground">{day(c.on)}</p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

const sumOf = <T,>(of: (r: T) => number) => (rows: T[]) => rs(rows.reduce((n, r) => n + of(r), 0));

/** Like every total of the report: orders whose cost is missing are left out. */
/** Purchases, material and petty cash of an order, in one figure; its details name each. */
const otherSpend = (r: ProfitRow) => r.purchases + r.material + r.petty;

const pricedSum = (of: (r: ProfitRow) => number) => (rows: ProfitRow[]) => sumOf(of)(rows.filter((r) => r.profit != null));

function ProfitTable({ rows, running }: { rows: ProfitRow[]; running?: boolean }) {
  return (
    <RegisterTable
      rows={rows}
      rowKey={(r) => r.order_id}
      more={(r) => `${r.media} ${r.stores} ${r.missing.join(" ")}`}
      search="Order, client or line item"
      empty={running ? "No order is running." : "No order closed in these dates."}
      detail={(r) => <OrderDetails id={r.order_id} />}
      filters={{
        "Order No": (r) => r.order_no,
        "Closed on": { date: (r) => r.closed_on },
        "Order date": { date: (r) => r.order_date },
        Client: (r) => r.client,
        CSM: (r) => r.csm,
        Income: { number: (r) => r.income, unit: "₹" },
        "Cost to make": { number: (r) => r.production, unit: "₹" },
        Payments: { number: (r) => r.payments, unit: "₹" },
        Purchases: { number: (r) => otherSpend(r), unit: "₹" },
        "All expenses": { number: (r) => r.expenses, unit: "₹" },
        "Profit or loss": { number: (r) => r.profit, unit: "₹" },
        Result: (r) => (r.profit == null ? "Cost missing" : r.profit < 0 ? "Loss" : "Profit"),
      }}
      columns={[
        { heads: ["Order No", running ? "Order date" : "Closed on"], width: 15, tone: "key", cell: (r) => <OrderNo of={r} id={r.order_id} no={r.order_no} sub={day(running ? r.order_date : r.closed_on)} />, total: (rows) => { const out = rows.filter((r) => r.profit == null).length; return <>Total of {rows.length - out}{out > 0 && <Sub className="font-normal">{out} without a cost left out</Sub>}</>; } },
        { heads: ["Client", "CSM"], width: 18, cell: (r) => <><Who client={r.client} csm={r.csm} /><Cases cases={r.cases} /></> },
        { heads: ["Income"], width: 13, align: "right", tone: "key", cell: (r) => <><Rs v={r.income} strong />{r.write_off > 0 && <Sub>{rs(r.write_off)} written off</Sub>}</>, total: pricedSum((r) => r.income) },
        { heads: ["Cost to make"], width: 13, align: "right", cell: (r) => <Rs v={r.production} />, total: pricedSum((r) => r.production) },
        { heads: ["Payments", "Purchases"], width: 13, align: "right", cell: (r) => <><Rs v={r.payments} />{r.expected > 0 && <Sub>{rs(r.expected)} expected</Sub>}{otherSpend(r) !== 0 && <Sub>{rs(otherSpend(r))} purchases and petty cash</Sub>}</>, total: (all) => <>{pricedSum((r) => r.payments)(all)}<Sub className="font-normal">{pricedSum(otherSpend)(all)} purchases and petty cash</Sub></> },
        { heads: ["All expenses"], width: 13, align: "right", tone: "money", cell: (r) => <Rs v={r.expenses} strong />, total: pricedSum((r) => r.expenses) },
        { heads: ["Profit or loss", "Result"], width: 16, align: "right", cell: (r) => <Result r={r} />, total: sumOf((r) => r.profit ?? 0) },
      ]}
    />
  );
}

function GroupTable({ name, rows }: { name: string; rows: { name: string; orders: number; income: number; expenses: number; profit: number }[] }) {
  const columns: RegisterColumn<ProfitGroup>[] = [
    { heads: [name], width: 28, tone: "key", cell: (r) => <span className="font-semibold">{r.name}</span> },
    { heads: ["Count"], width: 10, align: "right", cell: (r) => <span className="tabular-nums">{num(r.orders)}</span>, total: (rs) => num(rs.reduce((n, r) => n + r.orders, 0)) },
    { heads: ["Income"], width: 20, align: "right", cell: (r) => <Rs v={r.income} />, total: sumOf((r) => r.income) },
    { heads: ["Expenses"], width: 20, align: "right", tone: "money", cell: (r) => <Rs v={r.expenses} />, total: sumOf((r) => r.expenses) },
    { heads: ["Profit or loss"], width: 20, align: "right", cell: (r) => <><Rs v={r.profit} strong tone={r.profit < 0 ? "bad" : "good"} />{r.profit < 0 && <Sub>Loss</Sub>}</>, total: sumOf((r) => r.profit) },
  ];
  return (
    <RegisterTable
      key={name}
      rows={rows}
      rowKey={(r) => r.name}
      search={`Search ${name.toLowerCase()}`}
      columns={columns}
      filters={{ [name]: (r) => r.name, Count: { number: (r) => r.orders }, Income: { number: (r) => r.income, unit: "₹" }, Expenses: { number: (r) => r.expenses, unit: "₹" }, "Profit or loss": { number: (r) => r.profit, unit: "₹" } }}
    />
  );
}

type View = "orders" | "running" | "months" | "branches" | "clients" | "csms" | "items" | "company";

export function ProfitLossView({ data, onCosts }: { data: ProfitAndLoss; onCosts: () => void }) {
  const [view, setView] = useState<View>("orders");
  const [only, setOnly] = useState<"Profit" | "Loss" | "Cost missing" | null>(null);
  const t = data.totals;
  // One branch picked at the top leaves nothing to compare.
  if (view === "branches" && !data.by_branch.length) setView("orders");
  const rows = data.rows.filter((r) => !only || (only === "Cost missing" ? r.profit == null : r.profit != null && r.profit < 0 === (only === "Loss")));
  const pick = (p: NonNullable<typeof only>) => ({ on: only === p, onClick: () => (setView("orders"), setOnly(only === p ? null : p)) });
  return (
    <div className="grid gap-4">
      {data.missing.length > 0 && (
        <section className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-[#ff7a00]/60 bg-[#ff7a00]/10 p-3 sm:p-4">
          <AlertTriangle className="h-6 w-6 shrink-0 text-[#f26a00]" aria-hidden />
          <div className="min-w-0 flex-1 basis-60">
            <p className="font-semibold">{plural(data.missing.length, "line item needs a cost", "line items need a cost")}</p>
            <p className="text-sm text-muted-foreground">
              {t.left_out > 0 ? `${plural(t.left_out, "closed order")} worth ${rs(t.left_out_value)} ${t.left_out === 1 ? "is" : "are"} left out of every total until then. ` : ""}
              {data.missing.slice(0, 4).map((m) => m.media).join(", ")}
              {data.missing.length > 4 && ` and ${data.missing.length - 4} more`}
            </p>
          </div>
          <Button onClick={onCosts}>Type the costs</Button>
        </section>
      )}
      <Hero
        tone={t.net < 0 ? "orange" : "blue"}
        label={data.whole ? (t.net < 0 ? "Net loss" : "Net profit") : t.net < 0 ? "Loss on these orders" : "Profit on these orders"}
        value={rs(Math.abs(t.net))}
        note={data.whole ? "After every expense of the company" : "Company expenses are left out while a CSM or a client is picked."}
      >
        <Figures
          items={[
            { label: "Whole income", value: rs(t.income), note: plural(t.orders, "closed order") },
            { label: "Whole expenses", value: rs(t.all_expenses) },
            { label: "Whole profit", value: rs(t.profit_sum), note: `${plural(t.profit_orders, "order")} in profit`, ...pick("Profit") },
            { label: "Whole loss", value: rs(t.loss_sum), note: `${plural(t.loss_orders, "order")} in loss`, ...pick("Loss") },
          ]}
        />
      </Hero>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="From income to profit" description="Before tax. What was written off is out of the income already.">
          <Waterfall
            steps={[
              { label: "Income", amount: t.income, total: true },
              { label: "Cost to make", amount: t.production },
              { label: "Order payments", amount: t.payments },
              { label: "Order purchases", amount: t.purchases },
              { label: "Material given", amount: t.material },
              { label: "Petty cash on orders", amount: t.petty },
              { label: "Profit from orders", amount: t.order_profit, total: true },
              ...data.company.map((c) => ({ label: c.kind, amount: c.amount })),
              ...(data.whole ? [{ label: t.net < 0 ? "Net loss" : "Net profit", amount: t.net, total: true }] : []),
            ]}
          />
        </Panel>
        <Panel title="Month by month">
          <TrendChart money data={data.by_month} series={[{ key: "income", label: "Income", color: BLUE }, { key: "expenses", label: "Expenses", color: ORANGE }]} />
        </Panel>
        <Panel title="What free work cost you" description="Nothing is earned on it, so all of it is loss.">
          <BarList color={ORANGE} format={rs} empty="No free work in these dates." rows={data.free.map((f) => ({ label: f.kind, value: f.cost, sub: plural(f.lines, "line") }))} />
        </Panel>
        <Panel title="Line items that earn the most">
          <BarList color={BLUE} format={rs} rows={data.by_media.filter((m) => m.profit > 0).slice(0, 6).map((m) => ({ label: m.media, value: m.profit, sub: `on ${rs(m.income)}` }))} />
        </Panel>
      </div>
      <TablePanel
        title={view === "running" ? "Running orders: not final" : view === "company" ? "Company expenses" : "Profit and loss"}
        description={view === "running" ? "Open orders as they stand today. They are in no total above." : view === "orders" ? "Press a row to see what each line cost and who was paid." : undefined}
        picked={view === "orders" ? only : null}
        onClear={() => setOnly(null)}
      >
        <ViewTabs<View>
          label="Show"
          className="mb-3"
          value={view}
          onChange={setView}
          counts={{ orders: data.rows.length, running: data.running.rows.length }}
          views={[
            { key: "orders", label: "Closed orders" },
            { key: "running", label: "Running" },
            { key: "months", label: "By month" },
            ...(data.by_branch.length ? [{ key: "branches" as const, label: "By branch" }] : []),
            { key: "clients", label: "By client" },
            { key: "csms", label: "By CSM" },
            { key: "items", label: "By line item" },
            ...(data.whole ? [{ key: "company" as const, label: "Company expenses" }] : []),
          ]}
        />
        {view === "orders" && <ProfitTable rows={rows} />}
        {view === "running" && <ProfitTable rows={data.running.rows} running />}
        {view === "months" && <GroupTable name="Month" rows={data.by_month.map((m) => ({ name: m.label, orders: m.orders, income: m.income, expenses: m.expenses, profit: m.net }))} />}
        {view === "branches" && (
          <>
            {data.whole && <p className="mb-3 text-sm text-muted-foreground">Each branch with its own costs. Costs of no branch are under Head office and are not split.</p>}
            <GroupTable name="Branch" rows={data.by_branch} />
          </>
        )}
        {view === "clients" && <GroupTable name="Client" rows={data.by_client} />}
        {view === "csms" && <GroupTable name="CSM" rows={data.by_csm} />}
        {view === "items" && <GroupTable name="Line item" rows={data.by_media.map((m) => ({ name: m.media, orders: m.lines, income: m.income, expenses: m.cost, profit: m.profit }))} />}
        {view === "company" && (
          <RegisterTable
            rows={data.company_rows.map((r, i) => ({ ...r, i }))}
            rowKey={(r) => r.i}
            search="Search company expenses"
            empty="No company expense in these dates."
            filters={{ Kind: (r) => r.kind, Date: { date: (r) => r.on }, "What for": (r) => r.what, Amount: { number: (r) => r.amount, unit: "₹" } }}
            columns={[
              { heads: ["Kind"], width: 20, tone: "key", cell: (r) => <span className="font-semibold">{r.kind}</span> },
              { heads: ["Date"], width: 15, cell: (r) => day(r.on) },
              { heads: ["What for", "Detail"], width: 45, cell: (r) => <>{r.what}{r.detail && <Sub>{r.detail}</Sub>}</> },
              { heads: ["Amount"], width: 20, align: "right", tone: "money", cell: (r) => <Rs v={r.amount} strong />, total: sumOf((r) => r.amount) },
            ]}
          />
        )}
      </TablePanel>
    </div>
  );
}
