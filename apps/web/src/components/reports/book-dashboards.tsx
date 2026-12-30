import { useMemo, useState } from "react";
import type { Book, BookRow } from "@/api/registers";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ageTone, bookColumns, bookFilters } from "./BookView";
import { BarList, Panel } from "./parts";
import { AgeLadder, BLUE, day, days, Figures, Hero, num, ORANGE, OrderNo, plural, Rs, rs, SplitBar, Sub, TablePanel, Tag } from "./register-parts";
import { RegisterTable } from "./RegisterTable";
import { OrderDetails } from "./registers";

/** The dashboards of the owner's Pending Order and Outstanding files (owner, 2026-12-30), with the same sums as the Excel download. */

const amount = (rows: BookRow[]) => Math.round(rows.reduce((n, r) => n + Number(r.amount), 0) * 100) / 100;
const age = (r: BookRow) => Number(r.age);
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");
const BRACKETS = ["0–30", "31–60", "Above 60"] as const;
const COLORS = [BLUE, "#ffc98a", ORANGE];
const uniqueBy = (rows: BookRow[], key: string) => [...new Set(rows.map((r) => String(r[key])))].sort((a, b) => a.localeCompare(b));

// ---------------------------------------------------------------------------------------

/** CSM by CSM, all and above 30 days, then each company against each CSM. A count opens its orders below. */
export function PendingReport({ data }: { data: Book }) {
  const [pick, setPick] = useState<{ csm: string; late: boolean } | null>(null);
  const [lateOnly, setLateOnly] = useState(false);
  const { rows, cols, stack, bands } = data.view;
  const late = rows.filter((r) => age(r) > 30);
  const csms = uniqueBy(rows, "csm").map((csm) => ({ csm, all: rows.filter((r) => r.csm === csm), late: late.filter((r) => r.csm === csm) })).sort((a, b) => a.all.length - b.all.length || a.csm.localeCompare(b.csm));
  const from = lateOnly ? late : rows;
  const matrix = uniqueBy(from, "client").map((client) => {
    const mine = from.filter((r) => r.client === client);
    return { client, total: amount(mine), by: csms.map((c) => amount(mine.filter((r) => r.csm === c.csm))) };
  }).sort((a, b) => b.total - a.total);
  const list = pick ? (pick.late ? late : rows).filter((r) => r.csm === pick.csm) : [];
  const count = (csm: string, isLate: boolean, n: number) => {
    const on = pick?.csm === csm && pick.late === isLate;
    return (
      <button type="button" disabled={!n} aria-pressed={on} aria-label={`${n} orders of ${csm}${isLate ? " above 30 days" : ""}`} onClick={() => setPick(on ? null : { csm, late: isLate })} className={cn("min-w-10 rounded-md px-2 py-1 font-bold tabular-nums text-[#1557c4] underline-offset-4 enabled:underline enabled:hover:bg-[#1d6ff2]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground dark:text-[#7db1ff]", on && "bg-[#ff7a00]/30")}>
        {n}
      </button>
    );
  };
  return (
    <div className="grid gap-4">
      <Figures items={data.figures.map((f) => ({ label: f.label, value: f.kind === "money" ? rs(f.value) : num(f.value), note: f.note }))} />
      <Panel title="CSM Wise Pending Orders" description="Press a number of orders to see them below.">
        <RegisterTable
          rows={csms}
          rowKey={(c) => c.csm}
          search="CSM"
          empty="Every order is billed."
          filters={{ "CSM Name": (c) => c.csm }}
          columns={[
            { heads: ["CSM Name"], width: 24, tone: "key", cell: (c) => <span className="font-bold">{c.csm}</span> },
            { heads: ["No Of Orders"], width: 14, align: "center", cell: (c) => count(c.csm, false, c.all.length), total: (xs) => num(xs.reduce((n, c) => n + c.all.length, 0)) },
            { heads: ["Pending Amount"], width: 20, align: "right", tone: "money", cell: (c) => <Rs v={amount(c.all)} strong />, total: (xs) => rs(xs.reduce((n, c) => n + amount(c.all), 0)) },
            { heads: ["Above 30 Days, Orders"], width: 18, align: "center", cell: (c) => count(c.csm, true, c.late.length), total: (xs) => num(xs.reduce((n, c) => n + c.late.length, 0)) },
            { heads: ["Above 30 Days, Amount"], width: 20, align: "right", tone: "money", cell: (c) => <Rs v={amount(c.late)} strong tone="bad" />, total: (xs) => rs(xs.reduce((n, c) => n + amount(c.late), 0)) },
          ]}
        />
      </Panel>
      {pick && (
        <TablePanel title={`${pick.csm}: ${plural(list.length, "order")}`} description="Oldest first. Press a row to see its line items." picked={pick.late ? "above 30 days" : "all orders"} onClear={() => setPick(null)}>
          <RegisterTable key={`${pick.csm}-${pick.late}`} rows={list} rowKey={(r) => String(r.order_id)} search="Order, client" filters={bookFilters(cols)} columns={bookColumns(cols, stack, bands)} detail={(r) => <OrderDetails id={Number(r.order_id)} />} />
        </TablePanel>
      )}
      <Panel
        title="Company And CSM Wise Pending Amount"
        actions={
          <div className="flex gap-1 rounded-lg border p-1" role="group" aria-label="Which orders">
            {([[false, "All"], [true, "Above 30 Days"]] as const).map(([v, text]) => (
              <button key={text} type="button" aria-pressed={lateOnly === v} onClick={() => setLateOnly(v)} className={cn("rounded-md px-3 py-1 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", lateOnly === v ? "bg-[#1d6ff2] text-white" : "hover:bg-muted")}>
                {text}
              </button>
            ))}
          </div>
        }
      >
        {matrix.length === 0 ? (
          <p className="py-8 text-center text-muted-foreground">No pending order here.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#1d6ff2]/30">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-[#1d6ff2] text-white">
                  <th scope="col" className="sticky left-0 bg-[#1d6ff2] px-3 py-2 text-left">Company Name</th>
                  {csms.map((c) => <th key={c.csm} scope="col" className="border-l border-white/30 px-2.5 py-2 text-right">{c.csm}</th>)}
                  <th scope="col" className="border-l border-white/30 px-3 py-2 text-right">Grand Total</th>
                </tr>
              </thead>
              <tbody>
                {matrix.map((m, n) => (
                  <tr key={m.client} className={cn("border-b border-[#1d6ff2]/15", n % 2 === 1 && "bg-[#1d6ff2]/[0.035]")}>
                    <th scope="row" className="sticky left-0 bg-card px-3 py-2 text-left font-semibold"><ClientName name={m.client} /></th>
                    {m.by.map((v, i) => <td key={csms[i]!.csm} className="border-l border-[#1d6ff2]/15 px-2.5 py-2 text-right tabular-nums">{v ? <Rs v={v} /> : <span className="text-muted-foreground">–</span>}</td>)}
                    <td className="border-l border-[#1d6ff2]/15 bg-[#ff7a00]/[0.06] px-3 py-2 text-right"><Rs v={m.total} strong /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-[#ff7a00]/15 font-bold">
                  <th scope="row" className="sticky left-0 bg-[#ffe6cf] px-3 py-2.5 text-left dark:bg-[#4a2a0c]">Grand Total</th>
                  {csms.map((c, i) => <td key={c.csm} className="px-2.5 py-2.5 text-right tabular-nums">{rs(matrix.reduce((n, m) => n + m.by[i]!, 0))}</td>)}
                  <td className="px-3 py-2.5 text-right tabular-nums">{rs(amount(from))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

interface ClientSum {
  name: string;
  short: string;
  person: string;
  phone: string;
  email: string;
  csm: string;
  rows: BookRow[];
  total: number;
  by: number[];
  oldest: number;
}
function useClients(data: Book, rows: BookRow[] = data.view.rows): ClientSum[] {
  return useMemo(() => {
    const by = new Map<string, BookRow[]>();
    for (const r of rows) by.set(String(r.client), [...(by.get(String(r.client)) ?? []), r]);
    return (data.clients ?? []).flatMap((c) => {
      const mine = by.get(c.name);
      if (!mine) return [];
      return [{ ...c, rows: mine, csm: uniqueBy(mine, "csm").join(", "), total: amount(mine), by: BRACKETS.map((b) => amount(mine.filter((r) => r.bracket === b))), oldest: Math.max(...mine.map(age)) }];
    }).sort((a, b) => b.total - a.total);
  }, [data, rows]);
}
const BANDS = [0, 31, 61];

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="grid gap-1.5">
      <span className="text-xs font-semibold text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="w-full sm:w-72"><SelectValue /></SelectTrigger>
        <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
    </label>
  );
}
/** Clients by short name, as everywhere on the page; two alike also show the full one. */
function useClientOptions(names: string[]) {
  const short = useShortClient();
  const all = names.map((n) => ({ value: n, short: short(n) }));
  return all.map((c) => ({ value: c.value, label: all.some((o) => o !== c && o.short === c.short) ? `${c.short} (${c.value})` : c.short })).sort((a, b) => a.label.localeCompare(b.label));
}

const ALL = "All";
export function ClientDashboard({ data }: { data: Book }) {
  const [csm, setCsm] = useState(ALL);
  const [client, setClient] = useState(ALL);
  const everything = data.view.rows;
  const clientOptions = useClientOptions(uniqueBy(everything, "client"));
  // A client comes before a CSM, as in the Excel file.
  const rows = useMemo(() => everything.filter((r) => (client !== ALL ? r.client === client : csm === ALL || r.csm === csm)), [everything, client, csm]);
  const clients = useClients(data, rows);
  const total = amount(rows);
  const by = BRACKETS.map((b) => ({ name: b, rows: rows.filter((r) => r.bracket === b) }));
  const over = amount(by[2]!.rows);
  const oldest = [...rows].sort((a, b) => age(b) - age(a) || Number(a.sno) - Number(b.sno)).slice(0, 15);
  const weighted = total > 0 ? rows.reduce((n, r) => n + Number(r.amount) * age(r), 0) / total : 0;
  const top = clients[0];
  const insights = !rows.length ? ["Nothing is outstanding."] : [
    `${top!.short} owes the most: ${share(top!.total, total)} of the outstanding.`,
    over > 0 ? `${rs(over)} is above 60 days, ${share(over, total)} of the total. Follow these up first.` : "Nothing is above 60 days.",
    `The oldest bill is ${oldest[0]!.bill_no} of ${oldest[0]!.client}, ${days(age(oldest[0]!))}.`,
    `The top 5 clients hold ${share(clients.slice(0, 5).reduce((n, c) => n + c.total, 0), total)} of the outstanding.`,
  ];
  return (
    <div className="grid gap-4">
      <section className="surface-panel grid gap-3 p-3 sm:flex sm:flex-wrap sm:p-4">
        <Pick label="CSM" value={csm} onChange={(v) => (setCsm(v), setClient(ALL))} options={[ALL, ...uniqueBy(everything, "csm")].map((v) => ({ value: v, label: v }))} />
        <Pick label="Or A Client" value={client} onChange={(v) => (setClient(v), v !== ALL && setCsm(ALL))} options={[{ value: ALL, label: ALL }, ...clientOptions]} />
      </section>
      <Hero label="Total Outstanding" value={rs(total)} note={`${plural(rows.length, "invoice")}, with tax`}>
        <Figures
          items={[
            { label: "Customers", value: num(clients.length) },
            { label: "Max Ageing", value: days(Math.max(0, ...rows.map(age))) },
            { label: "Average Ageing", value: days(Math.round(weighted * 10) / 10), note: "larger amounts count more" },
            { label: "Above 60 Days", value: rs(over), note: `${share(over, total)} of the total` },
          ]}
        />
      </Hero>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Ageing Mix" description="By the days since the invoice date.">
          <SplitBar stacked parts={by.map((b, i) => ({ name: `${b.name} Days (${plural(b.rows.length, "invoice")})`, amount: amount(b.rows), text: `${rs(amount(b.rows))}, ${share(amount(b.rows), total)}`, color: COLORS[i]! }))} />
        </Panel>
        <Panel title="Smart Insights">
          <ul className="grid gap-2">{insights.map((t, i) => <li key={t} className={cn("rounded-lg border-l-4 px-3 py-2 text-sm font-medium", i % 2 ? "border-[#1d6ff2] bg-[#1d6ff2]/[0.07]" : "border-[#ff7a00] bg-[#ff7a00]/[0.08]")}>{t}</li>)}</ul>
        </Panel>
        <Panel title="Top 10 Clients">
          <BarList color={ORANGE} format={rs} rows={clients.slice(0, 10).map((c) => ({ label: c.short, value: c.total, sub: `${share(c.total, total)}, ${plural(c.rows.length, "invoice")}`, onClick: () => setClient(c.name) }))} />
        </Panel>
        <Panel title="CSM Wise Outstanding">
          <BarList color={BLUE} format={rs} rows={uniqueBy(rows, "csm").map((name) => { const mine = rows.filter((r) => r.csm === name); return { label: name, value: amount(mine), sub: `${rs(amount(mine.filter((r) => age(r) > 60)))} above 60 days` }; }).sort((a, b) => b.value - a.value)} />
        </Panel>
      </div>
      <TablePanel title="Oldest 15 Invoices" description="Press a row to see its order's line items.">
        <Invoices rows={oldest} />
      </TablePanel>
    </div>
  );
}

const Invoices = ({ rows, client = true }: { rows: BookRow[]; client?: boolean }) => (
  <RegisterTable
    rows={rows}
    rowKey={(r) => String(r.sno)}
    search="Invoice, order, client"
    empty="Every bill is paid."
    detail={(r) => <OrderDetails id={Number(r.order_id)} />}
    filters={{ "Invoice No": (r) => String(r.bill_no), "Order No": (r) => String(r.order_no), "Invoice Date": { date: (r) => String(r.date) }, ...(client ? { "Client Name": (r: BookRow) => String(r.client) } : {}), "CSM Name": (r) => String(r.csm), Amount: { number: (r) => Number(r.amount), unit: "₹" }, "Days Outstanding": { number: age, unit: "days" }, "Age Bracket": (r) => String(r.bracket) }}
    columns={[
      { heads: ["Invoice No", "Order No"], width: 18, tone: "key", cell: (r) => <><span className="font-bold">{r.bill_no}</span><Sub><OrderNo of={r} id={Number(r.order_id)} no={String(r.order_no)} /></Sub></> },
      { heads: ["Invoice Date"], width: 14, cell: (r) => <span className="whitespace-nowrap">{day(String(r.date))}</span> },
      ...(client ? [{ heads: ["Client Name", "CSM Name"], width: 26, cell: (r: BookRow) => <><ClientName name={String(r.client)} className="font-semibold" /><Sub>{r.csm}</Sub></> }] : [{ heads: ["CSM Name"], width: 18, cell: (r: BookRow) => r.csm }]),
      { heads: ["Amount"], width: 16, align: "right" as const, tone: "money" as const, cell: (r: BookRow) => <Rs v={Number(r.amount)} strong />, total: (xs: BookRow[]) => rs(amount(xs)) },
      { heads: ["Days Outstanding", "Age Bracket"], width: 14, align: "center" as const, cell: (r: BookRow) => <><Tag tone={ageTone(age(r), BANDS)}>{days(age(r))}</Tag><Sub>{r.bracket}</Sub></> },
    ]}
  />
);

/** Outstanding Details: every client by age bracket, the highest first. */
export function ClientsView({ data }: { data: Book }) {
  const [bracket, setBracket] = useState<string | null>(null);
  const rows = data.view.rows;
  const clients = useClients(data);
  const total = amount(rows);
  const at = BRACKETS.indexOf(bracket as (typeof BRACKETS)[number]);
  const list = at < 0 ? clients : clients.filter((c) => c.by[at]! > 0);
  return (
    <div className="grid gap-4">
      <Hero label="Total Outstanding" value={rs(total)} note={`${plural(clients.length, "client")}, ${plural(rows.length, "invoice")}. Oldest ${days(Math.max(0, ...rows.map(age)))}`}>
        <AgeLadder value={bracket} onPick={setBracket} steps={BRACKETS.map((b) => { const mine = rows.filter((r) => r.bracket === b); return { name: b, label: `${b} days`, amount: amount(mine), count: `${share(amount(mine), total)} of the total` }; })} />
      </Hero>
      <TablePanel title={plural(list.length, "client")} description="The highest first. Press a client to see its invoices." picked={bracket && `${bracket} days`} onClear={() => setBracket(null)}>
        <RegisterTable
          rows={list}
          rowKey={(c) => c.name}
          search="Client, mobile, CSM, email"
          more={(c) => `${c.person} ${c.phone} ${c.email}`}
          empty="Every bill is paid."
          detail={(c) => <Invoices rows={[...c.rows].sort((a, b) => age(b) - age(a))} client={false} />}
          filters={{ "Client Name": (c) => c.name, "CSM Name": (c) => c.csm, "Total Outstanding": { number: (c) => c.total, unit: "₹" }, "0–30 Days": { number: (c) => c.by[0], unit: "₹" }, "31–60 Days": { number: (c) => c.by[1], unit: "₹" }, "Above 60 Days": { number: (c) => c.by[2], unit: "₹" }, "Max Ageing": { number: (c) => c.oldest, unit: "days" } }}
          columns={[
            { heads: ["Client Name", "CSM Name"], width: 20, tone: "key", cell: (c) => <><ClientName name={c.name} className="font-semibold" /><Sub>{c.csm}</Sub></> },
            { heads: ["Mobile No", "Client Email"], width: 18, cell: (c) => <>{c.phone || "—"}{c.email && <Sub className="as-typed break-all">{c.email}</Sub>}</> },
            { heads: ["Total Outstanding"], width: 14, align: "right", tone: "money", cell: (c) => <><Rs v={c.total} strong /><Sub>{share(c.total, total)}</Sub></>, total: (xs) => rs(xs.reduce((n, c) => n + c.total, 0)) },
            ...BRACKETS.map((b, i) => ({ heads: [`${b} Days`], width: 12, align: "right" as const, cell: (c: ClientSum) => <Rs v={c.by[i]!} tone={i === 2 ? "bad" : undefined} />, total: (xs: ClientSum[]) => rs(xs.reduce((n, c) => n + c.by[i]!, 0)) })),
            { heads: ["Max Ageing"], width: 10, align: "center", cell: (c) => <Tag tone={ageTone(c.oldest, BANDS)}>{days(c.oldest)}</Tag> },
          ]}
        />
      </TablePanel>
    </div>
  );
}

const SORTS = { Amount: (a: ClientSum, b: ClientSum) => b.by[2]! - a.by[2]!, Ageing: (a: ClientSum, b: ClientSum) => b.oldest - a.oldest, Name: (a: ClientSum, b: ClientSum) => a.name.localeCompare(b.name) };
export function OverdueView({ data }: { data: Book }) {
  const [sort, setSort] = useState<keyof typeof SORTS>("Amount");
  const clients = useClients(data).filter((c) => c.by[2]! > 0).sort(SORTS[sort]);
  const total = clients.reduce((n, c) => n + c.by[2]!, 0);
  return (
    <div className="grid gap-4">
      <Hero tone="orange" label="Outstanding Above 60 Days" value={rs(total)} note={plural(clients.length, "client")}>
        <Figures items={[{ label: "Average Per Client", value: rs(clients.length ? total / clients.length : 0) }, { label: "Max Ageing", value: days(Math.max(0, ...clients.map((c) => c.oldest))) }, { label: "Share Of All Outstanding", value: share(total, amount(data.view.rows)) }]} />
      </Hero>
      <TablePanel title="Overdue 60+" description="Whom to call. Press a client to see the invoices above 60 days." actions={<Pick label="Sort By" value={sort} onChange={(v) => setSort(v as keyof typeof SORTS)} options={Object.keys(SORTS).map((v) => ({ value: v, label: v }))} />}>
        <RegisterTable
          key={sort}
          rows={clients}
          rowKey={(c) => c.name}
          search="Client, contact, phone, CSM"
          more={(c) => `${c.short} ${c.phone}`}
          empty="Nothing is above 60 days."
          detail={(c) => <Invoices rows={c.rows.filter((r) => age(r) > 60).sort((a, b) => age(b) - age(a))} client={false} />}
          filters={{ "Customer Name": (c) => c.name, "Contact Person": (c) => c.person, "CSM Name": (c) => c.csm, "Outstanding (60+)": { number: (c) => c.by[2], unit: "₹" }, "Max Ageing": { number: (c) => c.oldest, unit: "days" } }}
          columns={[
            { heads: ["Client Name", "Customer Name"], width: 26, tone: "key", cell: (c) => <><span className="font-semibold">{c.short}</span>{c.name !== c.short && <Sub>{c.name}</Sub>}</> },
            { heads: ["Contact Person", "Contact Phone"], width: 20, cell: (c) => <>{c.person || "—"}{c.phone && <Sub><a href={`tel:${c.phone}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-[#1557c4] underline-offset-4 hover:underline dark:text-[#7db1ff]">{c.phone}</a></Sub>}</> },
            { heads: ["Outstanding (60+)"], width: 18, align: "right", tone: "money", cell: (c) => <Rs v={c.by[2]!} strong tone="bad" />, total: (xs) => rs(xs.reduce((n, c) => n + c.by[2]!, 0)) },
            { heads: ["CSM Name"], width: 16, cell: (c) => c.csm },
            { heads: ["Max Ageing"], width: 12, align: "center", cell: (c) => <Tag tone="strong">{days(c.oldest)}</Tag> },
          ]}
        />
      </TablePanel>
    </div>
  );
}

export function CustomerPage({ data }: { data: Book }) {
  const clients = useClients(data);
  const [picked, setPicked] = useState<string | null>(null);
  const options = useClientOptions(clients.map((c) => c.name));
  const c = clients.find((x) => x.name === picked) ?? clients[0];
  if (!c) return <Panel title="Customer Page"><p className="py-8 text-center text-muted-foreground">Every bill is paid.</p></Panel>;
  return (
    <div className="grid gap-4">
      <section className="surface-panel p-3 sm:p-4"><Pick label="Client" value={c.name} onChange={setPicked} options={options} /></section>
      <Hero label={c.name} value={rs(c.total)} note={[plural(c.rows.length, "invoice"), c.person, c.phone].filter(Boolean).join(", ")}>
        <Figures items={[...BRACKETS.map((b, i) => ({ label: `${b} Days`, value: rs(c.by[i]!) })), { label: "Max Ageing", value: days(c.oldest) }]} />
      </Hero>
      <TablePanel title="Unpaid Invoices" description="The oldest first. Press a row to see its order's line items.">
        <Invoices key={c.name} rows={[...c.rows].sort((a, b) => age(b) - age(a))} client={false} />
      </TablePanel>
    </div>
  );
}
