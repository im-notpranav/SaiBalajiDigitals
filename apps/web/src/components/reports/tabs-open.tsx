import { NameText } from "@/components/common/NameText";
import { ClientName } from "@/components/common/ClientName";
import { BarList, COLORS, DataTable, Panel, Pill, StatGrid, fmt } from "./parts";
import type { TabProps } from "./tabs";

/**
 * Today's position (owner, 2026-12-25): orders not fully billed, one row for each stage their lines
 * are in, and bills not fully paid. Neither follows the date range.
 */

const linkOf = (orderLink: TabProps["orderLink"]) => (row: any) => (row.order_id && orderLink ? orderLink(row.order_id) : null);
/** 2026-12-22 as 22/12/2026. */
const slashDay = (day: string | null) => (day ? day.split("-").reverse().join("/") : "—");
const count = (n: number, w: string) => `${fmt.n(n)} ${w}${n === 1 ? "" : "s"}`;
const orderCell = { key: "order_no", label: "Order No", className: "whitespace-nowrap font-mono text-xs font-semibold text-primary" };
const clientCell = { key: "client_short", label: "Client", render: (r: any) => <ClientName name={r.client} /> };

const STAGE_TONE: Record<string, "muted" | "info" | "warn" | "good"> = { "Not started": "muted", Production: "info", Installation: "warn", Billing: "good" };

export function PendingOrdersTab({ data, orderLink }: TabProps) {
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          ...(data.by_stage as any[]).map((s) => ({
            label: s.stage,
            value: fmt.n(s.orders),
            hint: s.orders ? `${count(s.lines, "line")}, oldest ${fmt.age(s.oldest)}` : "Nothing waiting",
            accent: s.stage === "Production" ? ("info" as const) : s.stage === "Not started" ? ("primary" as const) : ("orange" as const),
          })),
        ]}
      />
      <Panel
        title="Pending orders"
        description={`${count(data.totals.orders, "order")}, ${count(data.totals.lines, "line")} not billed. One row for each stage an order's lines are in; days count from when the first of those lines entered it. Click a row to open the order.`}
      >
        <DataTable
          rows={data.rows as any[]}
          limit={50}
          tone="blue"
          empty="No order is waiting for its bill."
          rowLink={linkOf(orderLink)}
          columns={[
            orderCell,
            { key: "order_date", label: "Order Date", className: "whitespace-nowrap", render: (r) => slashDay(r.order_date) },
            clientCell,
            { key: "csm", label: "CSM", className: "whitespace-nowrap" },
            { key: "stage", label: "Stage", render: (r) => <Pill tone={STAGE_TONE[r.stage]}>{r.stage}</Pill> },
            { key: "status", label: "Status", className: "whitespace-nowrap" },
            { key: "lines", label: "Lines", align: "right", render: (r) => `${r.lines} of ${r.order_lines}` },
            { key: "stores", label: "Stores", render: (r) => <span className="block max-w-56 truncate" title={r.stores}>{r.stores || "—"}</span> },
            { key: "media", label: "Media", render: (r) => <span className="block max-w-56 truncate" title={r.media}>{r.media ? <NameText>{r.media}</NameText> : "—"}</span> },
            { key: "sft", label: "SFT", align: "right", render: (r) => fmt.n(r.sft) },
            { key: "amount", label: "Line Amount", align: "right", render: (r) => fmt.inr(r.amount) },
            { key: "since", label: "In Stage Since", className: "whitespace-nowrap", render: (r) => slashDay(r.since) },
            { key: "days", label: "Days in Stage", align: "right", className: "font-semibold", render: (r) => fmt.age(r.days) },
            { key: "order_days", label: "Order Age", align: "right", render: (r) => fmt.age(r.order_days) },
          ]}
        />
      </Panel>
    </div>
  );
}

export function OutstandingTab({ data, orderLink }: TabProps) {
  const t = data.totals;
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          { label: "Total to be received", value: fmt.inr(t.to_receive), hint: `${count(t.invoices, "invoice")} on ${count(t.orders, "order")}`, accent: "orange" },
          { label: "Invoice amount", value: fmt.inr(t.invoice_amount), hint: "Tax included" },
          { label: "Advance received", value: fmt.inr(t.advance_received), hint: "Paid so far on these invoices", accent: "info" },
          { label: "Past credit days", value: fmt.n(t.overdue), hint: "Invoices", accent: "orange" },
        ]}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="By age">
          <BarList rows={(data.by_age as any[]).map((a) => ({ label: `${a.label} days`, value: a.to_receive, sub: count(a.invoices, "invoice") }))} format={fmt.inr} color={COLORS.orange} />
        </Panel>
        <Panel title="By client">
          <BarList rows={(data.by_client as any[]).slice(0, 12).map((c) => ({ label: c.short, value: c.to_receive, sub: `${count(c.invoices, "invoice")}, oldest ${fmt.age(c.oldest)}` }))} format={fmt.inr} color={COLORS.primary} empty="Nothing is due." />
        </Panel>
      </div>
      <Panel title="Outstanding invoices" description="Every invoice with money still to come. Click a row to open the order.">
        <DataTable
          rows={data.rows as any[]}
          limit={50}
          tone="blue"
          empty="No payment is pending."
          rowLink={linkOf(orderLink)}
          columns={[
            orderCell,
            { key: "invoice_no", label: "Invoice No", className: "whitespace-nowrap font-mono text-xs" },
            { key: "invoice_date", label: "Invoice Date", className: "whitespace-nowrap", render: (r) => slashDay(r.invoice_date) },
            clientCell,
            { key: "csm", label: "CSM", className: "whitespace-nowrap" },
            { key: "invoice_amount", label: "Invoice Amount", align: "right", render: (r) => fmt.inr(r.invoice_amount) },
            { key: "advance_received", label: "Advance Received", align: "right", render: (r) => fmt.inr(r.advance_received) },
            { key: "to_receive", label: "To Be Received", align: "right", className: "font-semibold", render: (r) => fmt.inr(r.to_receive) },
            { key: "days", label: "Ageing (Days)", align: "right", render: (r) => <span className={r.overdue_days > 0 ? "font-semibold text-destructive" : undefined}>{fmt.age(r.days)}</span> },
            { key: "overdue_days", label: "Overdue", align: "right", render: (r) => (r.overdue_days > 0 ? fmt.age(r.overdue_days) : "—") },
            { key: "last_paid", label: "Last Payment", className: "whitespace-nowrap", render: (r) => slashDay(r.last_paid) },
            { key: "order_date", label: "Order Date", className: "whitespace-nowrap", render: (r) => slashDay(r.order_date) },
            { key: "order_value", label: "Order Value", align: "right", render: (r) => fmt.inr(r.order_value) },
            { key: "po_number", label: "PO No", render: (r) => r.po_number || "—" },
            { key: "stores", label: "Stores", render: (r) => <span className="block max-w-56 truncate" title={r.stores}>{r.stores || "—"}</span> },
            { key: "contact", label: "Contact", className: "whitespace-nowrap", render: (r) => r.contact || "—" },
          ]}
        />
      </Panel>
    </div>
  );
}
