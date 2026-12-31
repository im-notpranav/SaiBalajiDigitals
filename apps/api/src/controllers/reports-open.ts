import { shortNames } from "../utils/client-short-names";
import { isGiven } from "../utils/given-lines";
import { billingFigures, billPayable, CREDIT_FIELDS, EPSILON, installedLeftToBill } from "../utils/order-billing";
import { creditDaysOf } from "../utils/cash-bill";
import { nameCashCustomers } from "../utils/cash-customer";
import { OPEN_STATUSES } from "../utils/order-status";
import { countedLines } from "../utils/redo";
import { prisma } from "../utils/prisma";
import { ageBucket, bucketLabels, calendarDays, istDay, round2 } from "../utils/report-range";
import type { Built } from "./reports-extra";

/**
 * Two reports of today's position (owner, 2026-12-25). Pending orders: numbered but not fully
 * billed, one row for each stage the order's lines are in, with how long they have waited there.
 * Outstanding: every bill not fully paid. Neither follows the date range.
 */

interface Filters {
  csm?: number;
  client?: string;
}
const orderWhere = (f: Filters) => ({ ...(f.csm ? { created_by: f.csm } : {}), ...(f.client ? { client_name: f.client } : {}) });

/** 2026-12-22 as 22/12/2026. */
const slashDay = (day: string | null) => (day ? day.split("-").reverse().join("/") : "");
const earliest = (ds: (Date | null | undefined)[]) => ds.reduce<Date | null>((a, d) => (d && (!a || d < a) ? d : a), null);

export const PENDING_STAGES = ["Not started", "Production", "Installation", "Billing"] as const;
export type PendingStage = (typeof PENDING_STAGES)[number];

interface PendingLine {
  id: number;
  order_store_id: number;
  machine_id: number | null;
  machine_assigned_at: Date | null;
  returned_at: Date | null;
  started_at: Date | null;
  production_completed: boolean;
  production_completed_at: Date | null;
  installed_at: Date | null;
  is_transport?: boolean;
  assignments: { assigned_at: Date }[];
}
interface PendingStore {
  no_printing: boolean;
  installed_at: Date | null;
  invoice: { created_at: Date } | null;
}

/** Where one line waits and since when; null once it is billed with its store. */
export function lineWaits(line: PendingLine, store: PendingStore, ordered: Date): { stage: PendingStage; since: Date } | null {
  const installed = line.installed_at ?? store.installed_at;
  // Transportation is not made or fitted: it waits only for its bill.
  if (line.is_transport && !installed) return null;
  // A line fitted after its store's bill was made is not on that bill.
  if (installed) return store.invoice && installed <= store.invoice.created_at ? null : { stage: "Billing", since: installed };
  if (line.production_completed) return { stage: "Installation", since: line.production_completed_at ?? ordered };
  if (store.no_printing) return { stage: "Installation", since: ordered };
  if (isGiven(line)) return { stage: "Production", since: earliest([line.started_at, line.machine_assigned_at, ...line.assignments.map((a) => a.assigned_at)]) ?? ordered };
  return { stage: "Not started", since: line.returned_at ?? ordered };
}

export async function pendingOrdersReport(f: Filters): Promise<Built> {
  const now = new Date();
  const [orders, short] = await Promise.all([
    prisma.order.findMany({
      where: { ...orderWhere(f), status: { in: OPEN_STATUSES }, merged_into_id: null },
      include: {
        items: { include: { assignments: { select: { assigned_at: true } } } },
        stores: { orderBy: { s_no: "asc" }, include: { invoice: { select: { created_at: true } } } },
        adjustments: { where: { status: "Approved" } },
        invoices: { select: { bill_amount: true, tax_amount: true, ...CREDIT_FIELDS } },
        billRequests: { where: { status: { in: ["REQUESTED", "SUBMITTED", "RETURNED"] } }, select: { id: true } },
      },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
    }),
    shortNames(),
  ]);

  await nameCashCustomers(orders, (o) => o, (o) => o.stores);
  const rows = orders.flatMap((o) => {
    const money = billingFigures(o);
    if (o.invoices.length > 0 && money.left_to_bill < EPSILON) return [];
    const storeOf = new Map(o.stores.map((s) => [s.id, s]));
    const groups = new Map<PendingStage, { lines: typeof o.items; since: Date }>();
    // Bills need not name their stores, so the amounts decide whether installed work is still unbilled.
    const billDue = installedLeftToBill(o) >= EPSILON;
    for (const line of countedLines(o.items)) {
      const at = lineWaits(line, storeOf.get(line.order_store_id)!, o.created_at);
      if (!at || (at.stage === "Billing" && !billDue)) continue;
      const g = groups.get(at.stage);
      groups.set(at.stage, { lines: [...(g?.lines ?? []), line], since: g && g.since < at.since ? g.since : at.since });
    }
    const base = {
      order_id: o.id,
      order_no: o.order_no,
      order_date: istDay(o.date),
      client: o.client_name,
      client_short: short(o.client_name),
      csm: o.creator_name,
      po_number: o.po_number ?? "",
      order_lines: countedLines(o.items).length,
      order_value: money.value,
      billed: money.billed,
      left_to_bill: money.left_to_bill,
      order_days: calendarDays(o.created_at, now),
    };
    const row = (stage: PendingStage, since: Date, lines: typeof o.items, status: string) => {
      const stores = [...new Set(lines.map((l) => l.order_store_id))].map((id) => storeOf.get(id)!);
      return {
        key: `${o.id}-${stage}`,
        ...base,
        stage,
        status,
        lines: lines.length,
        stores: [...new Set(stores.map((s) => `${s.store_name} (${s.location})`))].join(", "),
        media: [...new Set(lines.map((l) => l.media))].join(", "),
        sft: round2(lines.reduce((s, l) => s + Number(l.total_sft), 0)),
        amount: round2(lines.reduce((s, l) => s + Number(l.amount), 0)),
        since: istDay(since),
        days: calendarDays(since, now),
      };
    };
    if (o.items.length === 0) return [row("Not started", o.created_at, [], "Waiting for the CSM to add lines")];
    return PENDING_STAGES.flatMap((stage) => {
      const g = groups.get(stage);
      if (!g) return [];
      const started = g.lines.filter((l) => l.started_at || l.assignments.length > 0).length;
      const status =
        stage === "Not started" ? "Waiting for a machine"
        : stage === "Production" ? (started === 0 ? "In the machine queue" : started === g.lines.length ? "Printing" : `Printing ${started}, in queue ${g.lines.length - started}`)
        : stage === "Installation" ? "Waiting to be installed"
        : o.billRequests.length ? "Bill requested, with Accounts" : "Bill not requested";
      return [row(stage, g.since, g.lines, status)];
    });
  });

  const by_stage = PENDING_STAGES.map((stage) => {
    const xs = rows.filter((r) => r.stage === stage);
    return { stage, orders: xs.length, lines: xs.reduce((s, r) => s + r.lines, 0), sft: round2(xs.reduce((s, r) => s + r.sft, 0)), oldest: Math.max(0, ...xs.map((r) => r.days)) };
  });
  const totals = { orders: new Set(rows.map((r) => r.order_id)).size, lines: rows.reduce((s, r) => s + r.lines, 0), oldest: Math.max(0, ...rows.map((r) => r.days)) };
  return {
    data: { totals, by_stage, rows },
    sheets: [
      {
        name: "Pending orders",
        rows: rows.map((r, i) => ({
          "#": i + 1, "Order No": r.order_no, "Order Date": slashDay(r.order_date), Client: r.client, CSM: r.csm, "PO No": r.po_number, Stage: r.stage, Status: r.status,
          "Lines in stage": r.lines, "Lines in order": r.order_lines, Stores: r.stores, Media: r.media, SFT: r.sft, "Line amount": r.amount,
          "In stage since": slashDay(r.since), "Days in stage": r.days, "Order age (days)": r.order_days,
        })),
      },
      { name: "By stage", rows: by_stage.map((s) => ({ Stage: s.stage, Orders: s.orders, Lines: s.lines, SFT: s.sft, "Oldest (days)": s.oldest })) },
    ],
  };
}

const AGE_EDGES = [30, 60, 90];

export async function outstandingReport(f: Filters): Promise<Built> {
  const now = new Date();
  const [orders, clients, short] = await Promise.all([
    prisma.order.findMany({
      // Completed is an order closed by hand, its balance written off.
      where: { ...orderWhere(f), status: { not: "Completed" }, merged_into_id: null, invoices: { some: {} } },
      include: {
        items: true,
        adjustments: { where: { status: "Approved" } },
        stores: { orderBy: { s_no: "asc" }, select: { id: true, store_name: true, location: true, invoice_id: true } },
        invoices: true,
        payments: { select: { amount: true, paid_on: true } },
      },
    }),
    prisma.client.findMany({ select: { name: true, credit_days: true, contact_person: true, contact_number: true } }),
    shortNames(),
  ]);
  const clientBy = new Map(clients.map((c) => [c.name.trim().toLowerCase(), c]));

  // The client's terms go by the name on the order, so they are read before cash customers are named.
  const termsOf = new Map(orders.map((o) => [o.id, clientBy.get(o.client_name.trim().toLowerCase())]));
  const cash = await nameCashCustomers(orders, (o) => o, (o) => o.stores);

  const rows = orders
    .flatMap((o) => {
      const money = billingFigures(o);
      const client = termsOf.get(o.id);
      const cashPhone = cash.has(o.id) ? (cash.get(o.id)!.phone ?? "") : null;
      const lastPaid = o.payments.reduce<Date | null>((a, p) => (!a || p.paid_on > a ? p.paid_on : a), null);
      return o.invoices.flatMap((i) => {
        const total = billPayable(i);
        const received = round2(Number(i.amount_received ?? 0));
        const due = round2(Math.max(0, total - received));
        if (due < EPSILON) return [];
        // Aged from the invoice date Accounts entered.
        const billed = i.billing_date ?? i.created_at;
        const days = Math.max(0, calendarDays(billed, now));
        const credit = creditDaysOf(i, client?.credit_days);
        const stores = o.stores.filter((s) => s.invoice_id === i.id);
        return [{
          key: `inv-${i.id}`,
          order_id: o.id,
          order_no: o.order_no,
          order_date: istDay(o.date),
          client: o.client_name,
          client_short: short(o.client_name),
          contact: cashPhone ?? [client?.contact_person, client?.contact_number].filter(Boolean).join(", "),
          cash_phone: cashPhone,
          csm: o.creator_name,
          po_number: o.po_number ?? "",
          stores: [...new Set((stores.length ? stores : o.stores).map((s) => `${s.store_name} (${s.location})`))].join(", "),
          order_value: money.value,
          invoice_no: i.invoice_no,
          invoice_date: istDay(billed),
          bill_amount: round2(Number(i.bill_amount) - Number(i.credit_amount)),
          tax_amount: round2(Number(i.tax_amount) - Number(i.credit_tax)),
          invoice_amount: total,
          advance_received: received,
          to_receive: due,
          days,
          bucket: ageBucket(days, AGE_EDGES),
          credit_days: credit,
          overdue_days: Math.max(0, days - credit),
          last_paid: lastPaid ? istDay(lastPaid) : null,
          order_to_receive: money.outstanding,
        }];
      });
    })
    .sort((a, b) => b.invoice_date.localeCompare(a.invoice_date) || b.order_id - a.order_id);

  const add = (xs: typeof rows, key: "invoice_amount" | "advance_received" | "to_receive") => round2(xs.reduce((s, r) => s + r[key], 0));
  const group = (by: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, typeof rows>();
    for (const r of rows) m.set(by(r), [...(m.get(by(r)) ?? []), r]);
    return [...m].map(([name, xs]) => ({ name, invoices: xs.length, invoice_amount: add(xs, "invoice_amount"), advance_received: add(xs, "advance_received"), to_receive: add(xs, "to_receive"), oldest: Math.max(...xs.map((x) => x.days)) }));
  };
  const by_client = group((r) => r.client).sort((a, b) => b.to_receive - a.to_receive);
  const aged = new Map(group((r) => r.bucket).map((g) => [g.name, g]));
  const by_age = bucketLabels(AGE_EDGES).map((label) => ({ label, invoices: aged.get(label)?.invoices ?? 0, to_receive: aged.get(label)?.to_receive ?? 0 }));
  const totals = {
    invoices: rows.length,
    orders: new Set(rows.map((r) => r.order_id)).size,
    invoice_amount: add(rows, "invoice_amount"),
    advance_received: add(rows, "advance_received"),
    to_receive: add(rows, "to_receive"),
    overdue: rows.filter((r) => r.overdue_days > 0).length,
  };
  return {
    data: { totals, by_age, by_client: by_client.map((c) => ({ ...c, client: c.name, short: short(c.name) })), rows },
    sheets: [
      {
        name: "Outstanding",
        rows: rows.map((r, i) => ({
          "#": i + 1, "Order No": r.order_no, "Order Date": slashDay(r.order_date), Client: r.client, Contact: r.contact, CSM: r.csm, "PO No": r.po_number, Stores: r.stores,
          "Invoice No": r.invoice_no, "Invoice Date": slashDay(r.invoice_date), "Amount before tax": r.bill_amount, Tax: r.tax_amount, "Invoice Amount": r.invoice_amount,
          "Advance Received": r.advance_received, "Total To Be Received": r.to_receive, "Ageing (days)": r.days, "Age group": r.bucket, "Credit days": r.credit_days,
          "Overdue (days)": r.overdue_days, "Last payment": slashDay(r.last_paid), "Order Value": r.order_value,
        })),
      },
      { name: "By client", rows: by_client.map((c) => ({ Client: c.name, Invoices: c.invoices, "Invoice Amount": c.invoice_amount, "Advance Received": c.advance_received, "Total To Be Received": c.to_receive, "Oldest (days)": c.oldest })) },
      { name: "By age", rows: by_age.map((a) => ({ Age: a.label, Invoices: a.invoices, "Total To Be Received": a.to_receive })) },
    ],
  };
}
