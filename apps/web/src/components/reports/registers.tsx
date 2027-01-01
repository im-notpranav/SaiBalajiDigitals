import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchOrderLines, type ClosedRegister, type CloseKind, type OrderRegister, type OrderRow, type Receivables, type Stage, type UnbilledWork } from "@/api/registers";
import { Size } from "@/components/common/Size";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { BarList, Panel } from "./parts";
import { TrendChart } from "./TrendChart";
import { RegisterTable, type RegisterColumn } from "./RegisterTable";
import { AgeLadder, BLUE, Cases, day, days, Figures, Hero, num, ORANGE, OrderNo, PARTS, Pipeline, plural, Rs, rs, SplitBar, Sub, TablePanel, Tag, Who, type Tone } from "./register-parts";

/** Order Register, Unbilled Work, Receivables and Closed Register (owner, 2026-12-28). */

const total = <T,>(rows: T[], of: (r: T) => number) => rows.reduce((n, r) => n + of(r), 0);
const sumOf = <T,>(of: (r: T) => number) => (rows: T[]) => rs(total(rows, of));
const moreOf = (r: OrderRow) => `${r.po_number} ${r.stores} ${r.media}`;
const ofKind = <T extends OrderRow>(rows: T[], kind: string | null) => (kind ? rows.filter((r) => r.cases.includes(kind)) : rows);

const Stores = ({ r }: { r: OrderRow }) => (
  <>
    <div className="line-clamp-2" title={r.stores}>
      {r.stores || "No store yet"}
    </div>
    <Sub>
      {plural(r.store_count, "store")}, {plural(r.lines, "line")}, {num(r.sft)} sft
    </Sub>
  </>
);

/** The lines and bills of an opened row. */
export function OrderDetails({ id }: { id: number }) {
  const { data, error, refetch } = useQuery({ queryKey: ["register-order", id], queryFn: () => fetchOrderLines(id) });
  if (error) return <ErrorState bare error={error} onRetry={() => refetch()} />;
  if (!data) return <LoadingState bare label="Loading the lines…" />;
  return (
    <div className="grid gap-4">
      {data.lines.length === 0 && <p className="text-sm text-muted-foreground">No line items on this order yet.</p>}
      <ul className="grid gap-2 xl:grid-cols-2">
        {data.lines.map((l) => (
          <li key={l.id} className="flex items-start justify-between gap-3 rounded-lg border bg-card px-3 py-2">
            <div className="min-w-0">
              <p className="font-semibold"><NameText>{l.media}</NameText></p>
              <p className="text-sm text-muted-foreground">
                {l.store}
                {l.location && l.location !== l.store ? `, ${l.location}` : ""}
              </p>
              <p className="text-sm tabular-nums text-muted-foreground">
                {l.width > 0 && <><Size w={l.width} h={l.height} /> in, </>}qty {num(l.qty)}{l.per_piece ? "" : `, ${num(l.sft)} sft`}, at {rs(l.rate)} per {l.per_piece ? "piece" : "sft"}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-bold tabular-nums"><Rs v={l.amount} /></p>
              <p className="text-sm text-muted-foreground">{l.state}</p>
              {l.kind !== "Normal" && <Tag tone="orange">{l.kind}</Tag>}
            </div>
          </li>
        ))}
      </ul>
      {data.bills.length > 0 && (
        <p className="text-sm">
          <span className="font-semibold">Bills: </span>
          {data.bills.map((b) => `${b.no}${b.date ? ` of ${day(b.date)}` : ""}, ${rs(b.amount + b.tax)} with tax, ${rs(b.received)} received`).join("; ")}
        </p>
      )}
    </div>
  );
}

const orderColumn = <T extends OrderRow>(sub: string, of: (r: T) => string): RegisterColumn<T> => ({ heads: ["Order No", sub], width: 15, tone: "key", cell: (r) => <OrderNo of={r} id={r.order_id} no={r.order_no} sub={of(r)} /> });
const whoColumn = <T extends { client: string; csm: string }>(): RegisterColumn<T> => ({ heads: ["Client", "CSM"], width: 16, cell: (r) => <Who client={r.client} csm={r.csm} /> });

// ---------------------------------------------------------------------------------------

const STAGE_TONE: Record<Stage, Tone> = { "Not started": "grey", "In production": "blue", "To be installed": "blue", "To be billed": "orange", "Part billed or paid": "orange", "Waiting for payment": "strong", Closed: "green" };

export function OrderRegisterView({ data }: { data: OrderRegister }) {
  const [stage, setStage] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const t = data.totals;
  const most = Math.max(...data.stages.map((s) => s.orders), 1);
  const rows = ofKind(data.rows, kind).filter((r) => !stage || r.stage === stage);
  return (
    <div className="grid gap-4">
      <Panel title="Where the orders are now" description="Every order made in these dates. Press a stage to see only its orders.">
        <Pipeline value={stage} onPick={setStage} steps={data.stages.map((s) => ({ name: s.stage, big: String(s.orders), small: rs(s.value), share: s.orders / most }))} />
      </Panel>
      <Figures
        items={[
          { label: "Orders made", value: num(t.orders), note: rs(t.value) },
          { label: "Still open", value: num(t.open), note: rs(t.open_value) },
          { label: "Billed, before tax", value: rs(t.billed) },
          { label: "Received", value: rs(t.received) },
        ]}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Panel title="Value of orders by month" className="sm:col-span-2">
          <TrendChart money data={data.by_month} series={[{ key: "value", label: "Order value", color: BLUE }]} />
        </Panel>
        <Panel title="Kind of work" description="An order with both billed and free lines is in both.">
          <BarList color={ORANGE} rows={data.cases.map((c) => ({ label: c.name, value: c.orders, onClick: () => setKind(kind === c.name ? null : c.name) }))} />
        </Panel>
        <Panel title="By CSM">
          <BarList color={BLUE} format={rs} rows={data.by_csm.slice(0, 6).map((c) => ({ label: c.name, value: c.amount, sub: plural(c.orders, "order") }))} />
        </Panel>
      </div>
      <TablePanel title={plural(rows.length, "order")} description="Press a row to see its line items and bills." picked={[stage, kind].filter(Boolean).join(", ") || null} onClear={() => (setStage(null), setKind(null))}>
        <RegisterTable
          rows={rows}
          rowKey={(r) => r.order_id}
          more={moreOf}
          search="Order, client, store, PO, item"
          detail={(r) => <OrderDetails id={r.order_id} />}
          filters={{
            "Order No": (r) => r.order_no,
            "Order date": { date: (r) => r.order_date },
            Client: (r) => r.client,
            CSM: (r) => r.csm,
            Status: (r) => r.stage,
            "Kind of work": (r) => r.cases,
            "Order value": { number: (r) => r.value, unit: "₹" },
            Billed: { number: (r) => r.billed, unit: "₹" },
            Received: { number: (r) => r.received, unit: "₹" },
            "To collect": { number: (r) => r.to_collect, unit: "₹" },
          }}
          columns={[
            orderColumn("Order date", (r) => day(r.order_date)),
            whoColumn(),
            { heads: ["Stores and work"], width: 20, cell: (r) => <Stores r={r} /> },
            {
              heads: ["Status", "Kind of work"],
              width: 16,
              cell: (r) => (
                <>
                  <Tag tone={STAGE_TONE[r.stage]}>{r.status}</Tag>
                  <Sub>{r.stage === "Closed" ? day(r.closed_on) : r.stage_days != null ? (r.stage_days ? `for ${days(r.stage_days)}` : "since today") : null}</Sub>
                  <Cases cases={r.cases} />
                </>
              ),
            },
            { heads: ["Order value"], width: 11, align: "right", tone: "money", cell: (r) => <Rs v={r.value} strong />, total: sumOf((r) => r.value) },
            { heads: ["Billed", "Tax"], width: 11, align: "right", cell: (r) => <><Rs v={r.billed} />{r.tax > 0 && <Sub>+ {rs(r.tax)} tax</Sub>}</>, total: sumOf((r) => r.billed) },
            { heads: ["Received", "To collect"], width: 13, align: "right", tone: "money", cell: (r) => <><Rs v={r.received} />{r.to_collect > 0 && <Sub className="font-semibold text-[#a84300] dark:text-[#ffb870]">{rs(r.to_collect)} due</Sub>}</>, total: sumOf((r) => r.received) },
          ]}
        />
      </TablePanel>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

export function UnbilledView({ data }: { data: UnbilledWork }) {
  const [stage, setStage] = useState<string | null>(null);
  const [age, setAge] = useState<string | null>(null);
  const t = data.totals;
  const rows = data.rows.filter((r) => (!stage || (stage === "Ready to bill" ? r.ready > 0 : r.stages.includes(stage))) && (!age || r.bucket === age));
  return (
    <div className="grid gap-4">
      <Hero tone="orange" label="Installed and ready to bill now" value={rs(t.ready)} note={`${plural(t.ready_orders, "order")}: ask for these bills today`}>
        <Figures
          items={[
            { label: "Left to bill in all", value: rs(t.left), note: plural(t.orders, "order") },
            { label: "Still being made", value: rs(t.rest) },
            { label: "Billed in part", value: num(t.part_billed), note: "rest still to bill" },
            { label: "Oldest order", value: days(t.oldest) },
          ]}
        />
      </Hero>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Where the unbilled money is" description="Press a stage to see only its orders.">
          <SplitBar value={stage} onPick={setStage} parts={data.stages.map((s, i) => ({ name: s.stage === "Billing" ? "Ready to bill" : s.stage, amount: s.amount, text: rs(s.amount), color: s.stage === "Billing" ? ORANGE : [PARTS[2]!, BLUE, PARTS[3]!][i % 3]! }))} />
        </Panel>
        <Panel title="How old the orders are" description="Days since the order was made.">
          <AgeLadder value={age} onPick={setAge} steps={data.by_age.map((a) => ({ name: a.label, label: `${a.label} days`, amount: a.amount, count: plural(a.orders, "order") }))} />
        </Panel>
        <Panel title="Clients with the most to bill">
          <BarList color={ORANGE} format={rs} rows={data.by_client.slice(0, 7).map((c) => ({ label: c.short, value: c.amount, sub: plural(c.orders, "order") }))} />
        </Panel>
        <Panel title="By CSM">
          <BarList color={BLUE} format={rs} rows={data.by_csm.slice(0, 7).map((c) => ({ label: c.name, value: c.amount, sub: plural(c.orders, "order") }))} />
        </Panel>
      </div>
      <TablePanel title={`${plural(rows.length, "order")} not fully billed`} description="Oldest first. Press a row to see its line items." picked={[stage, age && `${age} days old`].filter(Boolean).join(", ") || null} onClear={() => (setStage(null), setAge(null))}>
        <RegisterTable
          rows={rows}
          rowKey={(r) => r.order_id}
          more={moreOf}
          search="Order, client, store, PO, item"
          empty="Every order is billed."
          detail={(r) => <OrderDetails id={r.order_id} />}
          filters={{
            "Order No": (r) => r.order_no,
            "Order date": { date: (r) => r.order_date },
            Client: (r) => r.client,
            CSM: (r) => r.csm,
            "Days old": { number: (r) => r.days, unit: "days" },
            "Next step": (r) => r.next,
            "Where it is": (r) => r.stages,
            "Order value": { number: (r) => r.value, unit: "₹" },
            "Ready to bill": { number: (r) => r.ready, unit: "₹" },
            "Left to bill": { number: (r) => r.left_to_bill, unit: "₹" },
          }}
          columns={[
            orderColumn("Order date", (r) => day(r.order_date)),
            whoColumn(),
            { heads: ["Stores and work"], width: 19, cell: (r) => <><Stores r={r} /><Cases cases={r.cases} /></> },
            { heads: ["Days old"], width: 8, align: "center", cell: (r) => <Tag tone={r.days > 60 ? "strong" : r.days > 15 ? "orange" : "blue"}>{r.days}</Tag> },
            { heads: ["Next step", "Where it is"], width: 17, cell: (r) => <><span className={r.ready > 0 ? "font-semibold text-[#c24e00] dark:text-[#ffa04d]" : "font-medium"}>{r.next}</span><Sub>{r.stages.map((s) => (s === "Billing" ? "Installed" : s)).join(", ")}</Sub></> },
            { heads: ["Order value", "Billed so far"], width: 12, align: "right", cell: (r) => <><Rs v={r.value} />{r.billed > 0 && <Sub>{rs(r.billed)} billed</Sub>}</>, total: sumOf((r) => r.value) },
            { heads: ["Ready to bill"], width: 12, align: "right", cell: (r) => <Rs v={r.ready} strong={r.ready > 0} />, total: sumOf((r) => r.ready) },
            { heads: ["Left to bill"], width: 12, align: "right", tone: "money", cell: (r) => <Rs v={r.left_to_bill} strong />, total: sumOf((r) => r.left_to_bill) },
          ]}
        />
      </TablePanel>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

export function ReceivablesView({ data }: { data: Receivables }) {
  const [age, setAge] = useState<string | null>(null);
  const [state, setState] = useState<string | null>(null);
  const t = data.totals;
  const rows = data.rows.filter((r) => (!age || r.bucket === age) && (!state || r.state === state));
  const pick = (s: string) => ({ onClick: () => setState(state === s ? null : s), on: state === s });
  return (
    <div className="grid gap-4">
      <Hero label="To collect, with tax" value={rs(t.to_receive)} note={`${plural(t.bills, "bill")} on ${plural(t.orders, "order")}`}>
        <Figures
          items={[
            { label: "Overdue", value: rs(t.overdue), note: plural(t.overdue_bills, "bill"), ...pick("Overdue") },
            { label: "Falls due in 7 days", value: rs(t.soon), note: plural(t.soon_bills, "bill"), ...pick("Due in 7 days") },
            { label: "Billed on these", value: rs(t.billed) },
            { label: "Received so far", value: rs(t.received) },
          ]}
        />
      </Hero>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="How long the money has waited" description="Days since the bill date. Press a step to see its bills.">
          <AgeLadder value={age} onPick={setAge} steps={data.by_age.map((a) => ({ name: a.label, label: `${a.label} days`, amount: a.to_receive, count: plural(a.invoices, "bill") }))} />
        </Panel>
        <Panel title="Clients who owe the most" description="The orange part is overdue.">
          <ul className="grid gap-2.5">
            {data.by_client.length === 0 && <li className="py-6 text-center text-sm text-muted-foreground">Nobody owes anything.</li>}
            {data.by_client.slice(0, 7).map((c) => (
              <li key={c.name}>
                <div className="mb-1 flex justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">{c.short} <span className="text-muted-foreground">{plural(c.bills, "bill")}</span></span>
                  <span className="shrink-0 font-semibold tabular-nums">{rs(c.amount)}</span>
                </div>
                <div className="flex h-2.5 gap-0.5" title={`${rs(c.overdue)} overdue`}>
                  <span className="rounded-sm" style={{ width: `${(c.overdue / data.by_client[0]!.amount) * 100}%`, background: ORANGE }} />
                  <span className="rounded-sm" style={{ width: `${((c.amount - c.overdue) / data.by_client[0]!.amount) * 100}%`, background: BLUE }} />
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <TablePanel title={`${plural(rows.length, "bill")} to collect`} description="The most overdue first. Press a row to see its order's line items." picked={[state, age && `${age} days since the bill`].filter(Boolean).join(", ") || null} onClear={() => (setState(null), setAge(null))}>
        <RegisterTable
          rows={rows}
          rowKey={(r) => `${r.order_id}-${r.invoice_no}`}
          more={(r) => `${r.contact} ${r.stores}`}
          search="Order, bill, client, contact"
          empty="Every bill is paid."
          detail={(r) => <OrderDetails id={r.order_id} />}
          filters={{
            "Order No": (r) => r.order_no,
            "Bill No": (r) => r.invoice_no,
            Client: (r) => r.client,
            CSM: (r) => r.csm,
            "Bill date": { date: (r) => r.invoice_date },
            State: (r) => r.state,
            "Days since bill": { number: (r) => r.days, unit: "days" },
            "Bill total": { number: (r) => r.invoice_amount, unit: "₹" },
            Received: { number: (r) => r.advance_received, unit: "₹" },
            "To collect": { number: (r) => r.to_receive, unit: "₹" },
          }}
          columns={[
            { heads: ["Order No", "Bill No"], width: 15, tone: "key", cell: (r) => <OrderNo of={r} id={r.order_id} no={r.order_no} sub={`Bill ${r.invoice_no}`} /> },
            { heads: ["Client", "CSM"], width: 19, cell: (r) => <><Who client={r.client} csm={r.csm} />{r.contact && <Sub>{r.contact}</Sub>}</> },
            { heads: ["Bill date", "Due on"], width: 13, cell: (r) => <><span className="whitespace-nowrap">{day(r.invoice_date)}</span><Sub>due {day(r.due_on)}</Sub></> },
            { heads: ["State", "Days since bill"], width: 14, cell: (r) => <><Tag tone={r.state === "Overdue" ? "strong" : r.state === "Due in 7 days" ? "orange" : "blue"}>{r.overdue_days > 0 ? `${days(r.overdue_days)} overdue` : r.state}</Tag><Sub>{days(r.days)} since bill</Sub></> },
            { heads: ["Bill total", "Tax"], width: 12, align: "right", cell: (r) => <><Rs v={r.invoice_amount} />{r.tax_amount > 0 && <Sub>{rs(r.tax_amount)} is tax</Sub>}</>, total: sumOf((r) => r.invoice_amount) },
            { heads: ["Received", "Last payment"], width: 12, align: "right", cell: (r) => <><Rs v={r.advance_received} />{r.last_paid && <Sub>{day(r.last_paid)}</Sub>}</>, total: sumOf((r) => r.advance_received) },
            { heads: ["To collect"], width: 12, align: "right", tone: "money", cell: (r) => <Rs v={r.to_receive} strong tone={r.overdue_days > 0 ? "bad" : undefined} />, total: sumOf((r) => r.to_receive) },
          ]}
        />
      </TablePanel>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

const HOW_TONE: Record<CloseKind, Tone> = { "Paid in full": "green", "Closed by admin": "orange", "Nothing to bill": "blue", Merged: "grey", Cancelled: "strong" };

export function ClosedView({ data }: { data: ClosedRegister }) {
  const [how, setHow] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const t = data.totals;
  const rows = ofKind(data.rows, kind).filter((r) => !how || r.how === how);
  return (
    <div className="grid gap-4">
      <Hero label="Orders closed" value={num(t.orders)} note={t.avg_days == null ? undefined : `${t.avg_days} days from order to close, on average`}>
        <Figures
          items={[
            { label: "Their value", value: rs(t.value) },
            { label: "Received", value: rs(t.received) },
            { label: "Written off", value: rs(t.written_off), note: plural(t.written_off_orders, "order") },
            { label: "Only free work", value: num(t.free), note: "nothing was billed" },
          ]}
        />
      </Hero>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="How they closed" description="Press one to see its orders.">
          <SplitBar value={how} onPick={setHow} parts={data.by_how.map((h, i) => ({ name: h.how, amount: h.orders, text: `${h.orders}${h.share == null ? "" : ` (${h.share}%)`}`, color: PARTS[i]! }))} />
        </Panel>
        <Panel title="How long they took" description="Days from the order to its close.">
          <BarList color={BLUE} rows={data.speed.map((s) => ({ label: s.label, value: s.orders }))} />
        </Panel>
        <Panel title="Orders closed by month">
          <TrendChart data={data.by_month} series={[{ key: "orders", label: "Orders closed", color: BLUE }]} />
        </Panel>
        <Panel title="Kind of work" description="Free of cost, reprint, warranty and every other case. Press one to see its orders.">
          <BarList color={ORANGE} rows={data.cases.map((c) => ({ label: c.name, value: c.orders, onClick: () => setKind(kind === c.name ? null : c.name) }))} />
        </Panel>
      </div>
      <TablePanel title={plural(rows.length, "closed order")} description="The latest first. Press a row to see its line items and bills." picked={[how, kind].filter(Boolean).join(", ") || null} onClear={() => (setHow(null), setKind(null))}>
        <RegisterTable
          rows={rows}
          rowKey={(r) => r.order_id}
          more={(r) => `${moreOf(r)} ${r.note}`}
          search="Order, client, store, PO, remark"
          empty="No order closed in these dates."
          detail={(r) => <OrderDetails id={r.order_id} />}
          filters={{
            "Order No": (r) => r.order_no,
            "Order date": { date: (r) => r.order_date },
            Client: (r) => r.client,
            CSM: (r) => r.csm,
            "Closed on": { date: (r) => r.closed_on },
            "Days taken": { number: (r) => r.days, unit: "days" },
            "How it closed": (r) => r.how,
            "Kind of work": (r) => r.cases,
            "Order value": { number: (r) => r.value, unit: "₹" },
            Received: { number: (r) => r.received, unit: "₹" },
            "Written off": { number: (r) => r.written_off, unit: "₹" },
          }}
          columns={[
            orderColumn("Order date", (r) => day(r.order_date)),
            whoColumn(),
            { heads: ["Stores and work"], width: 19, cell: (r) => <Stores r={r} /> },
            { heads: ["Closed on", "Days taken"], width: 12, cell: (r) => <><span className="whitespace-nowrap">{day(r.closed_on)}</span><Sub>{days(r.days)}</Sub></> },
            { heads: ["How it closed", "Kind of work"], width: 16, cell: (r) => <><Tag tone={HOW_TONE[r.how]}>{r.merged_into ? `Merged into ${r.merged_into}` : r.how}</Tag><Cases cases={r.cases} />{r.note && <Sub>{r.note}</Sub>}</> },
            { heads: ["Order value"], width: 12, align: "right", tone: "money", cell: (r) => <Rs v={r.value} strong />, total: sumOf((r) => r.value) },
            { heads: ["Received", "Written off"], width: 13, align: "right", cell: (r) => <><Rs v={r.received} />{r.written_off > 0 && <Sub className="font-semibold text-[#a84300] dark:text-[#ffb870]">{rs(r.written_off)} written off</Sub>}</>, total: sumOf((r) => r.received) },
          ]}
        />
      </TablePanel>
    </div>
  );
}
