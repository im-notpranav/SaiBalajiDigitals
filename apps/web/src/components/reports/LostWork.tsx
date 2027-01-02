import { useState, type ReactNode } from "react";
import { ClientName } from "@/components/common/ClientName";
import { NameText } from "@/components/common/NameText";
import { ViewTabs } from "@/components/common/ViewTabs";
import type { RowLinkTarget } from "@/hooks/useRowLink";
import { Opened } from "./BookView";
import { BarList, COLORS, DataTable, fmt, Panel, Pill, type Column } from "./parts";
import { Picked } from "./register-parts";

/**
 * Printing Wastage and the Loss report, simple and detailed (owner, 2027-01-02). Simple adds the work
 * up by reason, machine, media and CSM; a press on any of them shows its lines, each with the line as
 * it was first ordered and who chose the reason. Detailed is every line with every fact.
 */
export interface LostLine {
  key: string;
  order_id: number | null;
  date: string | null;
  order_no: string;
  client: string;
  csm: string;
  reason: string;
  note: string;
  store?: string;
  media: string;
  machine?: string;
  width: number | null;
  height: number | null;
  qty: number | null;
  sft: number | null;
  amount: number | null;
  original: string;
  again: string;
  chosen_by: string;
  approved_by: string;
  status?: string;
}
type By = "reason" | "machine" | "media" | "csm";
const TITLE: Record<By, string> = { reason: "By reason", machine: "By machine", media: "By media", csm: "By CSM" };
const slashDay = (day: string | null) => (day ? day.slice(0, 10).split("-").reverse().join("/") : "—");
const said = (v: string) => v || "—";

interface Group {
  name: string;
  lines: number;
  sft: number;
  amount: number;
}
function groupsOf(lines: LostLine[], by: By, measure: "sft" | "amount"): Group[] {
  const m = new Map<string, Group>();
  for (const l of lines) {
    const g = m.get(l[by]!) ?? { name: l[by]!, lines: 0, sft: 0, amount: 0 };
    g.lines++;
    g.sft += l.sft ?? 0;
    g.amount += l.amount ?? 0;
    m.set(g.name, g);
  }
  return [...m.values()].map((g) => ({ ...g, sft: Math.round(g.sft * 100) / 100 })).sort((a, b) => b[measure] - a[measure] || b.lines - a.lines);
}

export function LostWork({
  lines,
  all = lines,
  by,
  measure,
  amountHead,
  noun,
  empty,
  detailedNote,
  orderLink,
  children,
}: {
  /** The lines that count: approved ones. */
  lines: LostLine[];
  /** What the detailed view lists, where that is more than the lines that count. */
  all?: LostLine[];
  by: By[];
  /** What the bars are as long as. */
  measure: "sft" | "amount";
  amountHead: string;
  /** "Wasted" or "Lost". */
  noun: string;
  empty: string;
  detailedNote?: string;
  orderLink?: (id: number) => RowLinkTarget | null;
  /** More of the detailed view. */
  children?: ReactNode;
}) {
  const [view, setView] = useState<"simple" | "detailed">("simple");
  const [pick, setPick] = useState<{ by: By; name: string } | null>(null);
  const sft = (v: number) => `${fmt.n(v)} SFT`;
  const has = (key: keyof LostLine) => all.some((l) => l[key] != null && l[key] !== "");

  const order: Column<LostLine>[] = [
    { key: "date", label: "Date", className: "whitespace-nowrap", render: (r) => slashDay(r.date) },
    { key: "order_no", label: "Order No", className: "whitespace-nowrap text-primary" },
    { key: "client", label: "Customer Name", render: (r) => <ClientName name={r.client} /> },
  ];
  const reason: Column<LostLine>[] = [
    { key: "reason", label: "Reason", render: (r) => <Pill tone="bad">{r.reason}</Pill> },
    { key: "note", label: "Remarks", render: (r) => said(r.note) },
  ];
  const story: Column<LostLine>[] = [
    { key: "original", label: "Original Line", render: (r) => <div className="min-w-44">{said(r.original)}</div> },
    { key: "again", label: "Printed Again As", render: (r) => <div className="min-w-44">{said(r.again)}</div> },
    { key: "chosen_by", label: "Chosen By", className: "whitespace-nowrap font-medium", render: (r) => said(r.chosen_by) },
    { key: "approved_by", label: "Approved By", className: "whitespace-nowrap", render: (r) => said(r.approved_by) },
  ];
  const size: Column<LostLine>[] = [
    { key: "width", label: "Size (W)", render: (r) => r.width || "—" },
    { key: "height", label: "Size (H)", render: (r) => r.height || "—" },
    { key: "qty", label: "Qty" },
  ];
  const sum: Column<LostLine>[] = [
    { key: "sft", label: "SFT", render: (r) => (r.sft == null ? "—" : Number(r.sft).toFixed(1)) },
    { key: "amount", label: amountHead, align: "right", render: (r) => fmt.inr(r.amount) },
  ];
  const media: Column<LostLine> = { key: "media", label: "Media Name", render: (r) => <NameText>{r.media}</NameText> };
  const csm: Column<LostLine> = { key: "csm", label: "CSM", className: "whitespace-nowrap" };
  const machine: Column<LostLine>[] = has("machine") ? [{ key: "machine", label: "Machine", className: "whitespace-nowrap" }] : [];
  const status: Column<LostLine>[] = has("status") ? [{ key: "status", label: "Status", render: (r) => <Pill tone={r.status === "Confirmed" ? "good" : r.status === "Order remark" ? "info" : "warn"}>{r.status}</Pill> }] : [];
  const table = (rows: LostLine[], columns: Column<LostLine>[], key?: string) => (
    <DataTable key={key} rows={rows} limit={50} tone="blue" empty={empty} rowLink={(r) => (r.order_id && orderLink ? orderLink(r.order_id) : null)} columns={columns} />
  );
  const behind = pick ? lines.filter((l) => l[pick.by] === pick.name) : [];

  return (
    <div className="space-y-4">
      <ViewTabs label="How much to show" views={[{ key: "simple", label: "Simple" }, { key: "detailed", label: "Detailed" }]} value={view} onChange={setView} />
      {view === "simple" ? (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            {by.map((b, i) => (
              <Panel key={b} title={TITLE[b]} description="Press a name to see its lines.">
                <div className="max-h-96 overflow-y-auto overflow-x-hidden px-1.5">
                  <BarList
                    rows={groupsOf(lines, b, measure).map((g) => ({
                      label: g.name,
                      value: g[measure],
                      sub: `${g.lines} ${g.lines === 1 ? "line" : "lines"}, ${measure === "sft" ? fmt.inr(g.amount) : sft(g.sft)}`,
                      on: pick?.by === b && pick.name === g.name,
                      onClick: () => setPick(pick?.by === b && pick.name === g.name ? null : { by: b, name: g.name }),
                    }))}
                    format={measure === "sft" ? sft : fmt.inr}
                    color={i % 2 ? COLORS.info : COLORS.orange}
                    empty={empty}
                  />
                </div>
              </Panel>
            ))}
          </div>
          {pick && (
            <Opened at={`${pick.by}|${pick.name}`}>
              <Panel title={`${behind.length} ${noun.toLowerCase()} ${behind.length === 1 ? "line" : "lines"}`} description="The line as first ordered, what was printed again, and who chose the reason. Click a row to open the order." actions={<Picked value={pick.name} onClear={() => setPick(null)} />}>
                {table(behind, [...order, ...reason, ...story, ...sum], `${pick.by}|${pick.name}`)}
              </Panel>
            </Opened>
          )}
        </>
      ) : (
        <>
          <Panel title={`${noun} lines`} description={detailedNote ?? "Every line with every fact. Click a row to open the order."}>
            {table(all, [...order, csm, ...(has("store") ? [{ key: "store", label: "Store", render: (r: LostLine) => said(r.store ?? "") }] : []), ...reason, media, ...machine, ...size, ...sum, ...story, ...status])}
          </Panel>
          {children}
        </>
      )}
    </div>
  );
}
