import type { Prisma } from "@prisma/client";
import { redoSelect, storeLines } from "../utils/redo";
import { withRole } from "../utils/roles";
import { prisma } from "../utils/prisma";
import { NOT_CANCELLED } from "../utils/order-status";
import { computeTotals, LOSS_REMARKS } from "../utils/order-totals";
import { nameCashCustomers, seesCashContact } from "../utils/cash-customer";
import { shortNames } from "../utils/client-short-names";
import { lineStories, NO_STORY } from "../utils/line-story";
import { getSetting } from "../utils/app-settings";
import { istDay, istMonth, mean1, monthLabel, monthsOf, round1, round2, type ReportRange } from "../utils/report-range";

/**
 * Report tabs added with the Nov 17 change list: Printing (line by line, per operator),
 * Delay (days each order spent in each stage against the limits in Settings) and Turnover
 * (orders raised, billed and received, by month and by CSM).
 */

interface Sheet {
  name: string;
  rows: Record<string, unknown>[];
}
export interface Built {
  data: Record<string, unknown>;
  sheets: Sheet[];
}
export interface Viewer {
  id: number;
  role: string;
}
export interface ExtraFilters {
  csm?: number;
  client?: string;
  operator?: number;
}

const DAY_MS = 86_400_000;
const daysBetween = (a: Date, b: Date) => round1((b.getTime() - a.getTime()) / DAY_MS);
/** 2026-12-22 as 22/12/2026, the way the printing sheet writes it. */
const slashDay = (day: string | null) => (day ? day.split("-").reverse().join("/") : "");
const ist = (d: Date | null) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "");

// ---------------------------------------------------------------------------------------
// Printing: every line started or finished in the range
// ---------------------------------------------------------------------------------------

const PRINT_BATCH = 1000;
/** The printed lines themselves, for the tab and for the owner's Printing report. */
export async function printingLines(r: ReportRange, f: ExtraFilters, viewer: Viewer) {
  // An operator sees only their own work; the PM and admins may pick one operator or all.
  const operator = viewer.role === "PRODUCTION" ? viewer.id : f.operator;
  const inWindow = { gte: r.start, lt: r.end };
  const found = await prisma.orderItem.findMany({
    where: {
      AND: [
        { OR: [{ started_at: inWindow }, { production_completed_at: inWindow }, { assignments: { some: { completed_at: inWindow } } }] },
        ...(operator ? [{ OR: [{ started_by: operator }, { assignments: { some: { user_id: operator } } }] }] : []),
        ...(f.client ? [{ order: { client_name: f.client } }] : []),
        ...(f.csm ? [{ order: { created_by: f.csm } }] : []),
      ],
    },
    select: { id: true },
    orderBy: [{ production_completed_at: "asc" }, { started_at: "asc" }, { id: "asc" }],
    take: 100_000,
  });
  // A store is looked up by order and store together, and Postgres refuses that for a year of lines at once.
  const select = {
      id: true,
      media: true,
      width_inches: true,
      height_inches: true,
      qty: true,
      total_sft: true,
      started_at: true,
      started_by: true,
      production_completed: true,
      production_completed_at: true,
      redo_kind: true,
      redo_state: true,
      machine: { select: { name: true } },
      parts: { select: { machine: { select: { name: true } } } },
      orderStore: { select: { store_name: true, location: true } },
      order: { select: { id: true, order_no: true, client_name: true, creator_name: true } },
      assignments: { select: { user_id: true, completed_at: true, confirmed_by:true, confirmation_reason:true, user: { select: { name: true } } } },
  } satisfies Prisma.OrderItemSelect;
  const lines: Prisma.OrderItemGetPayload<{ select: typeof select }>[] = [];
  for (let i = 0; i < found.length; i += PRINT_BATCH) {
    const ids = found.slice(i, i + PRINT_BATCH).map((l) => l.id);
    const batch = new Map((await prisma.orderItem.findMany({ where: { id: { in: ids } }, select })).map((l) => [l.id, l]));
    for (const id of ids) if (batch.has(id)) lines.push(batch.get(id)!);
  }
  const starterIds = [...new Set(lines.flatMap((l) => [l.started_by, ...l.assignments.map(a => a.confirmed_by)]).filter((x): x is number => !!x))];
  const starters = new Map((await prisma.user.findMany({ where: { id: { in: starterIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));

  await nameCashCustomers(lines, (l) => l.order, (l) => [l.orderStore], seesCashContact(viewer.role));
  const short = await shortNames();
  const rows = lines.map((l) => {
    const workers = new Map<number, string>();
    if (l.started_by && (!operator || operator === l.started_by) && starters.get(l.started_by)) workers.set(l.started_by, starters.get(l.started_by)!);
    for (const a of l.assignments) if (!operator || operator === a.user_id) workers.set(a.user_id, a.user.name);
    const confirmations = viewer.role === "PRODUCTION" ? [] : l.assignments.filter(a=>a.confirmed_by && a.confirmation_reason)
      .map(a => a.user.name + " confirmed by " + (starters.get(a.confirmed_by!) ?? a.confirmed_by) + " — " + a.confirmation_reason);
    const finished = l.assignments.map((a) => a.completed_at).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime());
    const done = l.production_completed_at ?? finished[0] ?? null;
    const day = done ?? l.started_at;
    return {
      line_id: l.id,
      order_id: l.order.id,
      date: day ? istDay(day) : null,
      order_no: l.order.order_no,
      csm: l.order.creator_name,
      client: l.order.client_name,
      client_short: short(l.order.client_name),
      store: l.orderStore ? `${l.orderStore.store_name} (${l.orderStore.location})` : "",
      line_item: l.media,
      // A line shared by several machines counts once, under all their names.
      machine: machineNamesOf(l) || null,
      width: Number(l.width_inches),
      height: Number(l.height_inches),
      qty: Number(l.qty),
      sft: round2(Number(l.total_sft)),
      operators: [...workers.values()].join(", "),
      worker_entries: [...workers.entries()],
      confirmations: confirmations.join("; "),
      started: l.started_at,
      completed: done,
      done: l.production_completed,
      redo: l.redo_state ? l.redo_kind : null,
    };
  });
  return { rows, operator };
}

export async function printingReport(r: ReportRange, f: ExtraFilters, viewer: Viewer): Promise<Built> {
  const { rows, operator } = await printingLines(r, f, viewer);

  const byOperator = new Map<number, { operator: string; lines: number; sft: number; completed: number }>();
  const byMachine = new Map<string, { machine: string; lines: number; sft: number }>();
  for (const row of rows) {
    for (const [id, name] of row.worker_entries.length ? row.worker_entries : [[0,"Not recorded"] as const]) {
      const o = byOperator.get(id) ?? { operator: name, lines: 0, sft: 0, completed: 0 };
      o.lines++;
      o.sft = round2(o.sft + row.sft);
      if (row.done) o.completed++;
      byOperator.set(id, o);
    }
    const key = row.machine ?? "No machine";
    const m = byMachine.get(key) ?? { machine: key, lines: 0, sft: 0 };
    m.lines++;
    m.sft = round2(m.sft + row.sft);
    byMachine.set(key, m);
  }

  const operators =
    viewer.role === "PRODUCTION"
      ? []
      : await prisma.user.findMany({ where: { ...withRole("PRODUCTION"), is_active: true, deleted_at: null }, select: { id: true, name: true }, orderBy: { name: "asc" } });

  const totals = { lines: rows.length, sft: round2(rows.reduce((s, x) => s + x.sft, 0)), completed: rows.filter((x) => x.done).length };
  const opRows = [...byOperator.values()].sort((a, b) => b.sft - a.sft);
  const machineRows = [...byMachine.values()].sort((a, b) => b.sft - a.sft);
  return {
    data: { totals, rows: rows.slice(0, 2000).map(({worker_entries, ...row})=>row), row_count: rows.length, by_operator: opRows, by_machine: machineRows, operators, operator: operator ?? null },
    sheets: [
      {
        name: "Printing",
        // The owner's printing sheet, column for column (2026-12-22).
        rows: rows.map((x, i) => ({
          "#": i + 1,
          Date: slashDay(x.date),
          "Customer Name": x.client_short,
          "Order No": x.order_no,
          "Media Name": x.line_item,
          "Size (W)": x.width,
          "Size (H)": x.height,
          Qty: x.qty,
          SFT: round1(x.sft),
          Print: x.machine ?? "",
          "Printed By": x.operators,
        })),
      },
      {
        name: "Details",
        rows: rows.map((x, i) => ({
          "#": i + 1,
          "Order No": x.order_no,
          CSM: x.csm,
          Store: x.store,
          Started: ist(x.started),
          Completed: ist(x.completed),
          ...(viewer.role === "PRODUCTION" ? {} : { "Supervisor confirmation": x.confirmations }),
        })),
      },
      { name: "By operator", rows: opRows.map((o) => ({ Operator: o.operator, Lines: o.lines, Completed: o.completed, SFT: o.sft })) },
      { name: "By machine", rows: machineRows.map((m) => ({ Machine: m.machine, Lines: m.lines, SFT: m.sft })) },
    ],
  };
}

/** "CNC + UV Machine": every machine a line is on. */
const machineNamesOf = (l: { machine: { name: string } | null; parts: { machine: { name: string } }[] }) =>
  [...new Set(l.parts.map((p) => p.machine.name))].sort().join(" + ") || l.machine?.name || "";

// ---------------------------------------------------------------------------------------
// Loss: every order line, and every whole order, marked with a loss remark in the range
// ---------------------------------------------------------------------------------------

/** How each loss remark reads. */
const LOSS_LABEL: Record<string, string> = {
  Reprint: "Reprint",
  Sample: "Sample",
  UnderWarranty: "Under Warranty",
  FreeOfCost: "Free of Cost",
  Recce: "Recce order",
  Other: "Other",
};

export async function lossReport(r: ReportRange, f: ExtraFilters): Promise<Built> {
  const inWindow = { gte: r.start, lt: r.end };
  const lossTypes = [...LOSS_REMARKS] as any[];
  const orderWhere = { ...NOT_CANCELLED, ...(f.client ? { client_name: f.client } : {}), ...(f.csm ? { created_by: f.csm } : {}) };
  // A remark set before its date was kept falls back to the order's own date.
  const [lines, orders, short] = await Promise.all([
    prisma.orderItem.findMany({
      where: {
        remarks: { in: lossTypes },
        OR: [{ remarks_set_at: inWindow }, { remarks_set_at: null, order: { created_at: inWindow } }],
        order: orderWhere,
      },
      select: {
        id: true,
        media: true,
        width_inches: true,
        height_inches: true,
        qty: true,
        total_sft: true,
        amount: true,
        remarks: true,
        remarks_other_text: true,
        remarks_confirmed: true,
        remarks_set_at: true,
        orderStore: { select: { store_name: true, location: true } },
        order: { select: { id: true, order_no: true, client_name: true, creator_name: true, created_at: true } },
      },
    }),
    prisma.order.findMany({
      where: {
        remarks: { in: lossTypes },
        OR: [{ closed_at: inWindow }, { closed_at: null, created_at: inWindow }],
        ...orderWhere,
      },
      select: { id: true, order_no: true, client_name: true, creator_name: true, created_at: true, closed_at: true, remarks: true, remarks_other_text: true },
    }),
    shortNames(),
  ]);

  await nameCashCustomers(lines, (l) => l.order, (l) => [l.orderStore]);
  await nameCashCustomers(orders, (o) => o);
  const stories = await lineStories(lines.map((l) => l.id));
  const rows = [
    ...lines.map((l) => ({
      key: `line-${l.id}`,
      order_id: l.order.id,
      at: l.remarks_set_at ?? l.order.created_at,
      order_no: l.order.order_no,
      client: l.order.client_name,
      client_short: short(l.order.client_name),
      csm: l.order.creator_name,
      reason: LOSS_LABEL[l.remarks!] ?? String(l.remarks),
      note: l.remarks_other_text ?? "",
      store: l.orderStore ? `${l.orderStore.store_name} (${l.orderStore.location})` : "",
      line_item: l.media as string,
      width: Number(l.width_inches) as number | null,
      height: Number(l.height_inches) as number | null,
      qty: Number(l.qty) as number | null,
      sft: round2(Number(l.total_sft)) as number | null,
      amount: round2(Number(l.amount)) as number | null,
      status: l.remarks_confirmed ? "Confirmed" : "Waiting for approval",
      ...(stories.get(l.id) ?? NO_STORY),
    })),
    // A remark on the whole order carries no amount of its own: only line losses are money.
    ...orders.map((o) => ({
      key: `order-${o.id}`,
      order_id: o.id,
      at: o.closed_at ?? o.created_at,
      order_no: o.order_no,
      client: o.client_name,
      client_short: short(o.client_name),
      csm: o.creator_name,
      reason: LOSS_LABEL[o.remarks!] ?? String(o.remarks),
      note: o.remarks_other_text ?? "",
      store: "",
      line_item: "Whole order",
      width: null as number | null,
      height: null as number | null,
      qty: null as number | null,
      sft: null as number | null,
      amount: null as number | null,
      status: "Order remark",
      ...NO_STORY,
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .map(({ at, ...row }) => ({ ...row, date: istDay(at) }));

  // Only confirmed losses are money lost; one waiting for approval may still be refused.
  const byReason = new Map<string, { reason: string; lines: number; sft: number; amount: number }>();
  for (const row of rows) {
    if (row.status !== "Confirmed") continue;
    const g = byReason.get(row.reason) ?? { reason: row.reason, lines: 0, sft: 0, amount: 0 };
    g.lines++;
    g.sft = round2(g.sft + (row.sft ?? 0));
    g.amount = round2(g.amount + (row.amount ?? 0));
    byReason.set(row.reason, g);
  }
  const reasons = [...byReason.values()].sort((a, b) => b.amount - a.amount);
  return {
    data: {
      totals: {
        orders: new Set(rows.map((x) => x.order_id)).size,
        lines: lines.length,
        amount: round2(reasons.reduce((s, x) => s + x.amount, 0)),
        waiting: rows.filter((x) => x.status === "Waiting for approval").length,
      },
      by_reason: reasons,
      rows,
    },
    sheets: [
      {
        name: "Loss",
        rows: rows.map((x, i) => ({
          "#": i + 1,
          Date: slashDay(x.date),
          "Order No": x.order_no,
          "Customer Name": x.client_short,
          CSM: x.csm,
          "Loss Reason": x.reason,
          Remarks: x.note,
          Store: x.store,
          "Media Name": x.line_item,
          "Size (W)": x.width ?? "",
          "Size (H)": x.height ?? "",
          Qty: x.qty ?? "",
          SFT: x.sft ?? "",
          "Loss Amount": x.amount ?? "",
          Status: x.status,
          "Original Line": x.original,
          "Printed Again As": x.again,
          "Chosen By": x.chosen_by,
          "Approved By": x.approved_by,
        })),
      },
      { name: "By reason", rows: reasons.map((x) => ({ "Loss Reason": x.reason, Lines: x.lines, SFT: x.sft, "Loss Amount": x.amount })) },
    ],
  };
}

// ---------------------------------------------------------------------------------------
// Printing wastage: lines printed again (Reprint) or printed for show (Sample), in SFT and at
// their selling amount (owner, 2026-12-24)
// ---------------------------------------------------------------------------------------

export async function wastageReport(r: ReportRange, f: ExtraFilters): Promise<Built> {
  const inWindow = { gte: r.start, lt: r.end };
  const [lines, short] = await Promise.all([
    prisma.orderItem.findMany({
      where: {
        remarks: { in: ["Reprint", "Sample"] },
        // A remark set before its date was kept falls back to the order's own date.
        OR: [{ remarks_set_at: inWindow }, { remarks_set_at: null, order: { created_at: inWindow } }],
        order: { ...(f.client ? { client_name: f.client } : {}), ...(f.csm ? { created_by: f.csm } : {}) },
      },
      select: {
        id: true, media: true, width_inches: true, height_inches: true, qty: true, total_sft: true, amount: true,
        remarks: true, remarks_other_text: true, remarks_confirmed: true, remarks_set_at: true,
        machine: { select: { name: true } },
        parts: { select: { machine: { select: { name: true } } } },
        orderStore: { select: { store_name: true, location: true } },
        order: { select: { id: true, order_no: true, client_name: true, creator_name: true, created_at: true } },
      },
    }),
    shortNames(),
  ]);

  await nameCashCustomers(lines, (l) => l.order, (l) => [l.orderStore]);
  const stories = await lineStories(lines.map((l) => l.id));
  const rows = lines
    .map((l) => ({ ...l, at: l.remarks_set_at ?? l.order.created_at }))
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .map((l) => ({
      key: `line-${l.id}`,
      order_id: l.order.id,
      date: istDay(l.at),
      month: istMonth(l.at),
      order_no: l.order.order_no,
      client: l.order.client_name,
      client_short: short(l.order.client_name),
      csm: l.order.creator_name,
      reason: LOSS_LABEL[l.remarks!]!,
      note: l.remarks_other_text ?? "",
      store: l.orderStore ? `${l.orderStore.store_name} (${l.orderStore.location})` : "",
      media: l.media as string,
      // A line shared by several machines counts once, under all their names.
      machine: machineNamesOf(l) || "No machine",
      width: Number(l.width_inches),
      height: Number(l.height_inches),
      qty: Number(l.qty),
      sft: round2(Number(l.total_sft)),
      amount: round2(Number(l.amount)),
      confirmed: l.remarks_confirmed,
      ...(stories.get(l.id) ?? NO_STORY),
    }));

  // Only what the admin approved is wastage; a line still waiting may be refused.
  const lost = rows.filter((x) => x.confirmed);
  const waiting = rows.filter((x) => !x.confirmed);
  const sums = (xs: typeof rows) => ({ lines: xs.length, sft: round2(xs.reduce((s, x) => s + x.sft, 0)), amount: round2(xs.reduce((s, x) => s + x.amount, 0)) });
  const by = (key: "reason" | "media" | "machine" | "csm") => {
    const groups = new Map<string, typeof rows>();
    for (const x of lost) groups.set(x[key], [...(groups.get(x[key]) ?? []), x]);
    return [...groups].map(([name, xs]) => ({ name, ...sums(xs) })).sort((a, b) => b.sft - a.sft || b.amount - a.amount);
  };
  const by_month = monthsOf(r).map((m) => ({ month: m, label: monthLabel(m), ...sums(lost.filter((x) => x.month === m)) }));
  const groups = { by_reason: by("reason"), by_media: by("media"), by_machine: by("machine"), by_csm: by("csm") };
  const sheetOf = (title: string, xs: { name: string; lines: number; sft: number; amount: number }[]) => xs.map((x) => ({ [title]: x.name, Lines: x.lines, SFT: x.sft, "Selling amount": x.amount }));
  const lineSheet = (xs: typeof rows) =>
    xs.map((x, i) => ({
      "#": i + 1, Date: slashDay(x.date), "Order No": x.order_no, "Customer Name": x.client_short, CSM: x.csm, Reason: x.reason, Remarks: x.note, Store: x.store,
      "Media Name": x.media, Machine: x.machine, "Size (W)": x.width, "Size (H)": x.height, Qty: x.qty, SFT: x.sft, "Selling amount": x.amount,
      "Original Line": x.original, "Printed Again As": x.again, "Chosen By": x.chosen_by, "Approved By": x.approved_by,
    }));
  return {
    data: { totals: { ...sums(lost), waiting: sums(waiting) }, ...groups, by_month, rows: lost, waiting },
    sheets: [
      { name: "Wastage", rows: lineSheet(lost) },
      { name: "Waiting for approval", rows: lineSheet(waiting) },
      { name: "By reason", rows: sheetOf("Reason", groups.by_reason) },
      { name: "By media", rows: sheetOf("Media Name", groups.by_media) },
      { name: "By machine", rows: sheetOf("Machine", groups.by_machine) },
      { name: "By CSM", rows: sheetOf("CSM", groups.by_csm) },
      { name: "By month", rows: by_month.map((m) => ({ Month: m.label, Lines: m.lines, SFT: m.sft, "Selling amount": m.amount })) },
    ],
  };
}

// ---------------------------------------------------------------------------------------
// Delay: days per stage for orders raised in the range
// ---------------------------------------------------------------------------------------

export const STAGES = ["production", "installation", "invoice", "payment"] as const;
type Stage = (typeof STAGES)[number];
const STAGE_LABEL: Record<Stage, string> = { production: "Production", installation: "Installation", invoice: "Invoice", payment: "Payment" };

const latest = (ds: (Date | null | undefined)[]) => {
  const xs = ds.filter((d): d is Date => !!d);
  return xs.length ? new Date(Math.max(...xs.map((d) => d.getTime()))) : null;
};

export async function delayReport(r: ReportRange, f: ExtraFilters): Promise<Built> {
  const short = await shortNames();
  const limits = await getSetting("delay_limits");
  const orders = await prisma.order.findMany({
    where: {
      created_at: { gte: r.start, lt: r.end },
      merged_into_id: null,
      ...NOT_CANCELLED,
      ...(f.csm ? { created_by: f.csm } : {}),
      ...(f.client ? { client_name: f.client } : {}),
    },
    select: {
      id: true,
      order_no: true,
      client_name: true,
      creator_name: true,
      created_at: true,
      status: true,
      items: { select: { ...redoSelect, production_completed: true, production_completed_at: true } },
      stores: { select: { installed_at: true } },
      invoices: { select: { billing_date: true, payment_received_at: true } },
    },
    orderBy: { created_at: "asc" },
    take: 10_000,
  });
  await nameCashCustomers(orders, (o) => o);
  const now = new Date();
  const rows = orders.map((o) => {
    const lines = storeLines(o.items);
    const prodDone = lines.length > 0 && lines.every((i) => i.production_completed) ? latest(lines.map((i) => i.production_completed_at)) : null;
    const installDone = o.stores.length > 0 && o.stores.every((s) => s.installed_at) ? latest(o.stores.map((s) => s.installed_at)) : null;
    const billed = o.invoices.length > 0 && o.invoices.every((i) => i.billing_date) ? latest(o.invoices.map((i) => i.billing_date)) : null;
    const paid = o.invoices.length > 0 && o.invoices.every((i) => i.payment_received_at) ? latest(o.invoices.map((i) => i.payment_received_at)) : null;
    // Each stage runs from the end of the one before to its own end, or to now while open.
    const span = (from: Date | null, to: Date | null) => (from ? { days: Math.max(0, daysBetween(from, to ?? now)), open: !to } : null);
    const stages: Record<Stage, { days: number; open: boolean } | null> = {
      production: span(o.created_at, prodDone),
      installation: span(prodDone, installDone),
      invoice: span(installDone, billed),
      payment: span(billed, paid),
    };
    const late = STAGES.filter((s) => stages[s] && stages[s]!.days > limits[s]);
    const current = STAGES.find((s) => stages[s]?.open) ?? null;
    return {
      order_id: o.id,
      order_no: o.order_no,
      client: o.client_name,
      csm: o.creator_name,
      date: istDay(o.created_at),
      status: o.status,
      current,
      stages,
      late,
      total_days: daysBetween(o.created_at, paid ?? now),
    };
  });
  const summary = STAGES.map((s) => {
    const xs = rows.map((row) => row.stages[s]).filter((x): x is { days: number; open: boolean } => !!x);
    return {
      stage: s,
      label: STAGE_LABEL[s],
      limit: limits[s],
      orders: xs.length,
      average_days: mean1(xs.map((x) => x.days)),
      over_limit: rows.filter((row) => row.late.includes(s)).length,
      open_now: xs.filter((x) => x.open).length,
    };
  });
  const sorted = rows.slice().sort((a, b) => b.late.length - a.late.length || b.total_days - a.total_days);
  return {
    data: { limits, summary, rows: sorted.slice(0, 1500), row_count: rows.length, late_orders: rows.filter((x) => x.late.length > 0).length },
    sheets: [
      {
        name: "Stages",
        rows: summary.map((s) => ({ Stage: s.label, "Limit (days)": s.limit, Orders: s.orders, "Average days": s.average_days ?? "", "Over limit": s.over_limit, "Open now": s.open_now })),
      },
      {
        name: "Orders",
        rows: sorted.map((x) => ({
          "Order no": x.order_no,
          Date: x.date,
          Client: short(x.client),
          CSM: x.csm,
          Status: x.status,
          ...Object.fromEntries(STAGES.map((s) => [`${STAGE_LABEL[s]} days`, x.stages[s] ? `${x.stages[s]!.days}${x.stages[s]!.open ? " (open)" : ""}` : ""])),
          "Late in": x.late.map((s) => STAGE_LABEL[s]).join(", "),
        })),
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------
// Turnover: raised, billed and received, by month and by CSM
// ---------------------------------------------------------------------------------------

export async function turnoverReport(r: ReportRange, f: ExtraFilters): Promise<Built> {
  const scope = { ...(f.csm ? { created_by: f.csm } : {}), ...(f.client ? { client_name: f.client } : {}) };
  const [raised, billed, received] = await Promise.all([
    prisma.order.findMany({
      where: { ...scope, ...NOT_CANCELLED, created_at: { gte: r.start, lt: r.end }, merged_into_id: null },
      select: { created_at: true, created_by: true, creator_name: true, items: true, adjustments: { where: { status: "Approved" } } },
    }),
    prisma.invoice.findMany({
      where: { billing_date: { gte: r.start, lt: r.end }, order: scope },
      select: { billing_date: true, bill_amount: true, order: { select: { created_by: true, creator_name: true } } },
    }),
    // The payment ledger, so advances and part payments count on the day they came in.
    prisma.orderPayment.findMany({
      where: { paid_on: { gte: r.start, lt: r.end }, order: scope },
      select: { paid_on: true, amount: true, order: { select: { created_by: true, creator_name: true } } },
    }),
  ]);
  type Figures = { orders: number; raised: number; billed: number; received: number };
  const months = new Map(monthsOf(r).map((m) => [m, { month: m, label: monthLabel(m), orders: 0, raised: 0, billed: 0, received: 0 }]));
  const csms = new Map<string, Figures & { csm: string }>();
  const csmRow = (id: number | null, name: string) => {
    const key = String(id ?? name);
    const row = csms.get(key) ?? { csm: name, orders: 0, raised: 0, billed: 0, received: 0 };
    csms.set(key, row);
    return row;
  };
  for (const o of raised) {
    const value = computeTotals(o.items, o.adjustments).total_amount;
    const m = months.get(istMonth(o.created_at));
    if (m) {
      m.orders++;
      m.raised = round2(m.raised + value);
    }
    const c = csmRow(o.created_by, o.creator_name);
    c.orders++;
    c.raised = round2(c.raised + value);
  }
  for (const i of billed) {
    const v = Number(i.bill_amount);
    const m = months.get(istMonth(i.billing_date!));
    if (m) m.billed = round2(m.billed + v);
    const c = csmRow(i.order.created_by, i.order.creator_name);
    c.billed = round2(c.billed + v);
  }
  for (const i of received) {
    const v = Number(i.amount);
    const m = months.get(istMonth(i.paid_on));
    if (m) m.received = round2(m.received + v);
    const c = csmRow(i.order.created_by, i.order.creator_name);
    c.received = round2(c.received + v);
  }
  const byMonth = [...months.values()];
  const byCsm = [...csms.values()].sort((a, b) => b.raised - a.raised);
  const totals = {
    orders: raised.length,
    raised: round2(byMonth.reduce((s, m) => s + m.raised, 0)),
    billed: round2(byMonth.reduce((s, m) => s + m.billed, 0)),
    received: round2(byMonth.reduce((s, m) => s + m.received, 0)),
  };
  const sheetRow = (x: Figures) => ({ Orders: x.orders, "Order value": x.raised, Billed: x.billed, Received: x.received });
  return {
    data: { totals, by_month: byMonth, by_csm: byCsm },
    sheets: [
      { name: "By month", rows: byMonth.map((m) => ({ Month: m.label, ...sheetRow(m) })) },
      { name: "By CSM", rows: byCsm.map((c) => ({ CSM: c.csm, ...sheetRow(c) })) },
    ],
  };
}
