import { useState } from "react";
import { ClientName } from "@/components/common/ClientName";
import { BarList, COLORS, DataTable, Panel, Pill, StatGrid, fmt, words } from "./parts";
import { TrendChart } from "./TrendChart";
import type { TabProps } from "./tabs";

/**
 * Report tabs added with the Nov 17 change list: Printing (line by line), Turnover (raised,
 * billed and received) and Delay (days in each stage against the limits in Settings).
 */

const linkOf = (orderLink: TabProps["orderLink"]) => (row: any) => (row.order_id && orderLink ? orderLink(row.order_id) : null);
/** 2026-12-22 as 22/12/2026, as on the printing sheet. */
const slashDay = (day: string | null) => (day ? day.split("-").reverse().join("/") : "—");

export function PrintingTab({ data, orderLink }: TabProps) {
  const t = data.totals;
  const rows = (data.rows as any[]).map((r, i) => ({ ...r, key: r.line_id, no: i + 1 }));
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          { label: "Lines", value: fmt.n(t.lines), hint: "Started or finished in the range" },
          { label: "Finished", value: fmt.n(t.completed), accent: "success" },
          { label: "SFT", value: fmt.n(t.sft), accent: "info" },
          { label: "Operators", value: fmt.n(data.by_operator.length), accent: "orange" },
        ]}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="SFT by operator">
          <BarList rows={data.by_operator.slice(0, 12).map((o: any) => ({ label: o.operator, value: o.sft, sub: `${o.lines} lines` }))} color={COLORS.orange} />
        </Panel>
        <Panel title="SFT by machine">
          <BarList rows={data.by_machine.map((m: any) => ({ label: m.machine, value: m.sft, sub: `${m.lines} lines` }))} />
        </Panel>
      </div>
      <Panel
        title="Printing"
        description={data.row_count > rows.length ? `First ${rows.length} of ${data.row_count} lines; the Excel file has all.` : "Every line started or finished in the range."}
      >
        <DataTable
          rows={rows}
          limit={50}
          filters
          tone="blue"
          rowLink={linkOf(orderLink)}
          columns={[
            { key: "no", label: "#", align: "right" },
            { key: "date", label: "Date", className: "whitespace-nowrap", render: (r) => slashDay(r.date) },
            { key: "client_short", label: "Customer Name", render: (r) => <ClientName name={r.client} /> },
            { key: "order_no", label: "Order No", className: "whitespace-nowrap font-mono text-xs font-semibold text-primary" },
            { key: "line_item", label: "Media Name" },
            { key: "width", label: "Size (W)", align: "right" },
            { key: "height", label: "Size (H)", align: "right" },
            { key: "qty", label: "Qty", align: "right" },
            { key: "sft", label: "SFT", align: "right", className: "bg-amber-100/70 font-semibold dark:bg-amber-500/10", render: (r) => Number(r.sft).toFixed(1) },
            { key: "machine", label: "Print", render: (r) => r.machine ?? "—" },
            { key: "operators", label: "Printed By", render: (r) => r.operators || "—" },
          ]}
        />
      </Panel>
    </div>
  );
}

/** Printed again (Reprint) or for show (Sample): what it cost in SFT and selling amount (owner, 2026-12-24). */
export function WastageTab({ data, orderLink }: TabProps) {
  const t = data.totals;
  const bars = (rows: any[]) => rows.map((r) => ({ label: r.name, value: r.sft, sub: `${r.lines} ${r.lines === 1 ? "line" : "lines"} · ${fmt.inr(r.amount)}` }));
  const sft = (v: number) => `${fmt.n(v)} SFT`;
  const table = (rows: any[], empty: string) => (
    <DataTable
      rows={rows}
      limit={50}
      tone="blue"
      empty={empty}
      rowLink={linkOf(orderLink)}
      columns={[
        { key: "date", label: "Date", className: "whitespace-nowrap", render: (r) => slashDay(r.date) },
        { key: "order_no", label: "Order No", className: "whitespace-nowrap font-mono text-xs font-semibold text-primary" },
        { key: "client_short", label: "Customer Name", render: (r) => <ClientName name={r.client} /> },
        { key: "csm", label: "CSM", className: "whitespace-nowrap" },
        { key: "reason", label: "Reason", render: (r) => <Pill tone="bad">{r.reason}</Pill> },
        { key: "note", label: "Remarks", render: (r) => r.note || "—" },
        { key: "media", label: "Media Name" },
        { key: "machine", label: "Machine", className: "whitespace-nowrap" },
        { key: "qty", label: "Qty", align: "right" },
        { key: "sft", label: "SFT", align: "right", render: (r) => Number(r.sft).toFixed(1) },
        { key: "amount", label: "Selling Amount", align: "right", render: (r) => fmt.inr(r.amount) },
      ]}
    />
  );
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          { label: "Wasted", value: sft(t.sft), hint: "Approved Reprint and Sample lines", accent: "orange" },
          { label: "Selling amount", value: fmt.inr(t.amount), hint: "What those lines would have sold for", accent: "orange" },
          { label: "Lines", value: fmt.n(t.lines), accent: "info" },
          { label: "Waiting for approval", value: fmt.n(t.waiting.lines), hint: `${sft(t.waiting.sft)}, not counted`, accent: "warning" },
        ]}
      />
      <Panel title="Wastage by month" description="Selling amount of the approved lines.">
        <TrendChart data={data.by_month} money series={[{ key: "amount", label: "Selling amount", color: COLORS.orange }]} />
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="By reason"><BarList rows={bars(data.by_reason)} format={sft} color={COLORS.orange} empty="No wastage in this range." /></Panel>
        <Panel title="By machine"><BarList rows={bars(data.by_machine)} format={sft} color={COLORS.info} empty="No wastage in this range." /></Panel>
        <Panel title="By media"><BarList rows={bars(data.by_media.slice(0, 12))} format={sft} color={COLORS.info} empty="No wastage in this range." /></Panel>
        <Panel title="By CSM"><BarList rows={bars(data.by_csm.slice(0, 12))} format={sft} color={COLORS.orange} empty="No wastage in this range." /></Panel>
      </div>
      <Panel title="Wasted lines" description="Click a row to open the order.">{table(data.rows, "No approved Reprint or Sample line in this range.")}</Panel>
      {data.waiting.length > 0 && <Panel title="Waiting for approval" description="Not counted above until the Admin approves.">{table(data.waiting, "")}</Panel>}
    </div>
  );
}

export function LossTab({ data, orderLink }: TabProps) {
  const t = data.totals;
  const rows = data.rows as any[];
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          { label: "Orders with loss", value: fmt.n(t.orders) },
          { label: "Lines marked loss", value: fmt.n(t.lines), accent: "info" },
          { label: "Loss amount", value: fmt.inr(t.amount), hint: "Confirmed lines only", accent: "orange" },
          { label: "Waiting for approval", value: fmt.n(t.waiting), hint: "Not counted in the amount", accent: "warning" },
        ]}
      />
      <Panel title="Loss by reason">
        <BarList
          rows={data.by_reason.map((r: any) => ({ label: r.reason, value: r.amount, sub: `${r.lines} ${r.lines === 1 ? "line" : "lines"}` }))}
          format={fmt.inr}
          color={COLORS.orange}
          empty="No confirmed loss in this range."
        />
      </Panel>
      <Panel title="Orders marked as loss" description="Every line, or whole order, marked Reprint, Sample, Under Warranty, Free of Cost, Recce order or Other. Click a row to open the order.">
        <DataTable
          rows={rows}
          limit={50}
          filters
          tone="blue"
          empty="No order is marked as loss in this range."
          rowLink={linkOf(orderLink)}
          columns={[
            { key: "date", label: "Date", className: "whitespace-nowrap", render: (r) => slashDay(r.date) },
            { key: "order_no", label: "Order No", className: "whitespace-nowrap font-mono text-xs font-semibold text-primary" },
            { key: "client_short", label: "Customer Name", render: (r) => <ClientName name={r.client} /> },
            { key: "csm", label: "CSM", className: "whitespace-nowrap" },
            { key: "reason", label: "Loss Reason", render: (r) => <Pill tone="bad">{r.reason}</Pill> },
            { key: "note", label: "Remarks", render: (r) => r.note || "—" },
            { key: "store", label: "Store", render: (r) => r.store || "—" },
            { key: "line_item", label: "Media Name" },
            { key: "sft", label: "SFT", align: "right", render: (r) => (r.sft == null ? "—" : Number(r.sft).toFixed(1)) },
            { key: "amount", label: "Loss Amount", align: "right", render: (r) => fmt.inr(r.amount) },
            { key: "status", label: "Status", render: (r) => <Pill tone={r.status === "Confirmed" ? "good" : r.status === "Order remark" ? "info" : "warn"}>{r.status}</Pill> },
          ]}
        />
      </Panel>
    </div>
  );
}

export function TurnoverTab({ data }: TabProps) {
  const t = data.totals;
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          { label: "Orders raised", value: fmt.n(t.orders) },
          { label: "Order value", value: fmt.inr(t.raised), accent: "info" },
          { label: "Billed", value: fmt.inr(t.billed), accent: "orange" },
          { label: "Received", value: fmt.inr(t.received), accent: "success" },
        ]}
      />
      <Panel title="By month" description="Order value by order date, billed by invoice date, received by payment date.">
        <TrendChart
          data={data.by_month}
          money
          series={[
            { key: "raised", label: "Order value", color: COLORS.info },
            { key: "billed", label: "Billed", color: COLORS.orange },
            { key: "received", label: "Received", color: COLORS.success },
          ]}
        />
      </Panel>
      <Panel title="CSM business" description="Orders and money for orders each person raised.">
        <DataTable
          rows={(data.by_csm as any[]).map((c) => ({ ...c, key: c.csm }))}
          limit={50}
          columns={[
            { key: "csm", label: "CSM", className: "whitespace-nowrap font-medium" },
            { key: "orders", label: "Orders", align: "right" },
            { key: "raised", label: "Order value", align: "right", render: (r) => fmt.inr(r.raised) },
            { key: "billed", label: "Billed", align: "right", render: (r) => fmt.inr(r.billed) },
            { key: "received", label: "Received", align: "right", render: (r) => fmt.inr(r.received) },
            {
              key: "collected",
              label: "Collected",
              align: "right",
              render: (r) => {
                const pct = r.billed > 0 ? Math.min(100, Math.round((r.received / r.billed) * 100)) : null;
                if (pct == null) return <span className="text-muted-foreground">—</span>;
                return (
                  <span className="inline-flex items-center justify-end gap-2" title={`${pct}% of the billed amount received`}>
                    <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-muted sm:inline-block">
                      <span className={pct >= 80 ? "block h-full bg-success" : pct >= 50 ? "block h-full bg-warning" : "block h-full bg-destructive"} style={{ width: `${pct}%` }} />
                    </span>
                    <span className="tabular-nums">{pct}%</span>
                  </span>
                );
              },
            },
          ]}
        />
      </Panel>
    </div>
  );
}

const STAGE_LABEL: Record<string, string> = { production: "Production", installation: "Installation", invoice: "Invoice", payment: "Payment" };

export function DelayTab({ data, orderLink }: TabProps) {
  const [onlyLate, setOnlyLate] = useState(false);
  const allRows = (data.rows as any[]).map((r) => ({ ...r, key: r.order_id }));
  const rows = onlyLate ? allRows.filter((r) => r.late.length > 0) : allRows;
  const stageCell = (stage: string) => ({
    key: stage,
    label: STAGE_LABEL[stage]!,
    align: "right" as const,
    render: (r: any) => {
      const s = r.stages[stage];
      if (!s) return <span className="text-muted-foreground">—</span>;
      const late = r.late.includes(stage);
      return (
        <span className={late ? "font-semibold text-destructive" : s.open ? "text-warning" : undefined} title={s.open ? "Still in this stage" : undefined}>
          {fmt.age(s.days)}
          {s.open ? "…" : ""}
        </span>
      );
    },
  });
  return (
    <div className="space-y-4">
      <StatGrid
        items={[
          ...data.summary.map((s: any) => ({
            label: `${s.label} (limit ${s.limit}D)`,
            value: s.average_days == null ? "—" : `${s.average_days}D avg`,
            hint: `${s.over_limit} over limit · ${s.open_now} in it now`,
            accent: s.over_limit > 0 ? ("warning" as const) : ("success" as const),
          })),
        ]}
      />
      <Panel
        title="Orders by delay"
        description={`${data.late_orders} of ${data.row_count} orders raised in the range went over a stage limit. Red is over the limit; "…" means still in that stage. Limits are in Settings.`}
      >
        <div className="mb-3 inline-flex rounded-lg bg-muted p-0.5 text-xs" role="radiogroup" aria-label="Which orders">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              type="button"
              role="radio"
              aria-checked={onlyLate === v}
              onClick={() => setOnlyLate(v)}
              className={onlyLate === v ? "rounded-md bg-background px-2.5 py-1 font-medium shadow-sm" : "rounded-md px-2.5 py-1 font-medium text-muted-foreground"}
            >
              {v ? `Only late ${data.late_orders}` : `All ${allRows.length}`}
            </button>
          ))}
        </div>
        <DataTable
          rows={rows}
          empty={onlyLate ? "No order went over a limit in this range." : undefined}
          limit={50}
          rowLink={linkOf(orderLink)}
          columns={[
            { key: "order_no", label: "Order", className: "whitespace-nowrap font-mono text-xs font-semibold text-primary" },
            { key: "date", label: "Date", className: "whitespace-nowrap", render: (r) => fmt.date(r.date) },
            { key: "client", label: "Client", render: (r) => <ClientName name={r.client} /> },
            { key: "csm", label: "CSM", className: "whitespace-nowrap" },
            { key: "status", label: "Status", render: (r) => words(r.status) },
            stageCell("production"),
            stageCell("installation"),
            stageCell("invoice"),
            stageCell("payment"),
            { key: "total_days", label: "Total", align: "right", render: (r) => fmt.age(r.total_days) },
          ]}
        />
      </Panel>
    </div>
  );
}
