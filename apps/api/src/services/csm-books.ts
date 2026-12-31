import { wastageReport } from "../controllers/reports-extra";
import { daysFrom, flat, groupBy, type Book, type Col, type Group, type Row, type View } from "./books";
import { add, receivables, unbilledWork, type RegisterFilters } from "./registers";
import { addMonths, billsIn, HOUSE_NAME, monthSpan, targetMonths, thisMonth, topClients, type MonthRow } from "./csm-targets";
import { nameCashCustomers } from "../utils/cash-customer";
import { prisma } from "../utils/prisma";
import { parseRange, round2, todayIst, type ReportRange } from "../utils/report-range";

/**
 * The owner's CSM Target & Incentive file and CSM Monthly Review file, as reports of the app (owner,
 * 2026-12-30). Built like the other owner formats in books.ts: the page and the Excel file are both
 * made from what is here.
 */
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const money = (key: string, head: string, w: number, more: Partial<Col> = {}): Col => ({ key, head, kind: "money", w, sum: true, ...more });
const num = (key: string, head: string, w: number, more: Partial<Col> = {}): Col => ({ key, head, kind: "num", w, sum: true, ...more });
const SNO: Col = { key: "sno", head: "S.No", kind: "num", w: 7 };
const CSM: Col = { key: "csm", head: "CSM Name", kind: "text", w: 24 };
const reached: Col = { key: "reached", head: "Reached %", kind: "pct", w: 11, f: (r, at) => (r.reached == null ? undefined : `${at("achieved")}/${at("target")}`) };
const ratio = (a: number, b: number | null) => (b ? Math.round((a / b) * 10_000) / 10_000 : null);

const STATE: Record<MonthRow["incentive"]["state"], string> = { NONE: "Below Target", OPEN: "Not Decided", ELIGIBLE: "Eligible", NOT_ELIGIBLE: "Not Eligible", PAID: "Paid" };
const stateOf = (r: MonthRow) => (r.target === null ? "" : r.excess <= 0 && ["OPEN", "NONE"].includes(r.incentive.state) ? STATE.NONE : STATE[r.incentive.state]);

/** The clients on each CSM's list, by the CSM. */
async function clientLists(csm?: number) {
  const rows = await prisma.clientBranchCsm.findMany({ where: { csm_user_id: csm ?? { not: null }, client: { is_active: true } }, select: { csm_user_id: true, client: { select: { name: true } } } });
  const lists = new Map<number, Map<string, string>>();
  for (const r of rows) {
    const mine = lists.get(r.csm_user_id!) ?? new Map<string, string>();
    mine.set(r.client.name.trim().toLowerCase(), r.client.name);
    lists.set(r.csm_user_id!, mine);
  }
  return lists;
}

async function topGroup(from: string, to: string, csm?: number): Promise<Group> {
  const top = await topClients(from, to, csm);
  return {
    title: "Top 10 Clients", head: "Client Name", key: null, sums: ["amount", "last_year"], each: "Bills",
    cols: [money("amount", "Billed", 20), money("last_year", "Same Time Last Year", 20)],
    rows: top.map((t) => ({ name: t.client, lines: t.bills, sums: [t.billed, t.last_year] })),
  };
}

export async function targetsBook(range: ReportRange, f: RegisterFilters): Promise<Book> {
  const end = range.to.slice(0, 7) > thisMonth() ? thisMonth() : range.to.slice(0, 7);
  const from = range.from.slice(0, 7);
  const months: string[] = [];
  for (let m = from; m <= end; m = addMonths(m, 1)) months.push(m);
  const [data, lists, bills, top] = months.length
    ? await Promise.all([targetMonths(months, f.csm), clientLists(f.csm), billsIn(monthSpan(from, end), f.csm ? { created_by: f.csm } : {}), topGroup(from, end, f.csm)])
    : [[], new Map<number, Map<string, string>>(), [], await topGroup(from, from, f.csm)];

  const rows: Row[] = data.map((r, n) => {
    const paid = r.incentive.state === "PAID" ? round2(r.incentive.amount - r.incentive.recovered) : null;
    return {
      closed: null, sno: n + 1, csm: r.name, month: monthLabel(r.month), target: r.target, billed: r.billed, credit: r.credit, achieved: r.achieved, reached: ratio(r.achieved, r.target),
      above: r.target === null ? null : round2(r.achieved - r.target), incentive: r.target === null ? null : r.calculated, decision: stateOf(r), paid,
      remark: [r.incentive.reason, r.incentive.recovered ? `₹${r.incentive.recovered} taken back` : null, r.incentive.to_recover ? `₹${r.incentive.to_recover} to recover` : null].filter(Boolean).join(". "),
    };
  });
  const empty = "No target or bill in these months.";
  const cols: Col[] = [
    SNO, CSM, { key: "month", head: "Month", kind: "text", w: 12 }, money("target", "Target", 18), money("billed", "Billed", 18), money("credit", "Credit Notes", 16),
    money("achieved", "Achieved", 18, { f: (r, at) => (round2(Number(r.billed) - Number(r.credit)) === r.achieved ? `${at("billed")}-${at("credit")}` : undefined) }),
    reached, money("above", "Above / Below Target", 19, { f: (r, at) => (r.target == null ? undefined : `${at("achieved")}-${at("target")}`) }),
    money("incentive", "Incentive By Slabs", 17), { key: "decision", head: "Decision", kind: "text", w: 14 }, money("paid", "Incentive Paid", 16), { key: "remark", head: "Remarks", kind: "text", w: 32 },
  ];
  const detailed: View = {
    cols, rows, bands: [], empty,
    stack: [{ keys: ["csm", "month", "sno"], w: 17 }, { keys: ["target"], w: 13 }, { keys: ["achieved", "billed", "credit"], w: 17 }, { keys: ["reached"], w: 9 }, { keys: ["above"], w: 13 }, { keys: ["incentive"], w: 11 }, { keys: ["decision", "paid", "remark"], w: 20 }],
  };

  const by = new Map<string, MonthRow[]>();
  for (const r of data) by.set(r.user_id ? String(r.user_id) : r.name, [...(by.get(r.user_id ? String(r.user_id) : r.name) ?? []), r]);
  const targeted = new Set(data.flatMap((r) => r.user_id ?? []));
  const people = [...by.values()].map((xs) => {
    const { user_id, name } = xs[0]!;
    const house = !user_id && name === HOUSE_NAME;
    const billedTo = new Set(bills.filter((b) => (house ? b.csm === null || !targeted.has(b.csm) : b.csm === user_id)).map((b) => b.client.trim().toLowerCase()));
    const target = xs.some((x) => x.target !== null) ? add(xs, (x) => x.target ?? 0) : null;
    const achieved = add(xs, (x) => x.achieved);
    const list = user_id ? lists.get(user_id) : undefined;
    // The months of the owner's file have no bills behind them, so they cannot say which clients were active.
    const known = !xs.every((x) => x.past);
    return {
      closed: null, csm: name, target, achieved, reached: ratio(achieved, target), above: target === null ? null : round2(achieved - target), paid: target === null ? null : add(xs, (x) => (x.incentive.state === "PAID" ? x.incentive.amount - x.incentive.recovered : 0)),
      active: known ? billedTo.size : null, inactive: known && list ? [...list.keys()].filter((c) => !billedTo.has(c)).length : null,
    } satisfies Row;
  });
  const last = (r: Row) => Number(String(r.csm).toLowerCase().startsWith(HOUSE_NAME.toLowerCase()));
  people.sort((a, b) => last(a) - last(b) || Number(b.reached ?? 0) - Number(a.reached ?? 0));
  const simpleCols: Col[] = [SNO, CSM, money("target", "Target", 19), money("achieved", "Achieved", 19), reached, cols.find((c) => c.key === "above")!, money("paid", "Incentive Paid", 17), num("active", "Active Clients", 11), num("inactive", "Inactive Clients", 11)];
  const simple: View = { cols: simpleCols, rows: people.map((r, n) => ({ sno: n + 1, ...r })), stack: flat(simpleCols), bands: [], empty };

  const quarters = new Map<string, { title: string; rows: MonthRow[] }>();
  for (const r of data) {
    const [y, m] = r.month.split("-").map(Number) as [number, number];
    const q = m >= 4 ? Math.ceil((m - 3) / 3) : 4;
    const key = `${m >= 4 ? y : y - 1}-${q}`;
    const start = m >= 4 ? y : y - 1;
    quarters.set(key, { title: `Q${q} ${start}-${String(start + 1).slice(2)}`, rows: [...(quarters.get(key)?.rows ?? []), r] });
  }
  const goals = [cols.find((c) => c.key === "achieved")!, cols.find((c) => c.key === "target")!].map(({ f: _f, ...c }) => c);
  const quarterGroups: Group[] = [...quarters.values()].map(({ title, rows: xs }) => {
    const names = new Map<string, MonthRow[]>();
    for (const x of xs) names.set(x.name, [...(names.get(x.name) ?? []), x]);
    return { title, head: "CSM Name", key: null, sums: ["achieved", "target"], cols: goals, each: "Months", rows: [...names].map(([name, ys]) => ({ name, lines: ys.length, sums: [add(ys, (y) => y.achieved), add(ys, (y) => y.target ?? 0)] })).sort((a, b) => b.sums[0]! - a.sums[0]!) };
  });

  const withTarget = data.filter((r) => r.target !== null);
  const target = add(withTarget, (r) => r.target!), against = add(withTarget, (r) => r.achieved);
  const owed = add(data, (r) => r.incentive.to_recover), open = data.filter((r) => r.incentive.state === "OPEN" && r.excess > 0);
  return {
    title: "CSM Targets", simple, detailed,
    figures: [
      { label: "Target", value: target, kind: "money", note: months.length ? `${monthLabel(from)} to ${monthLabel(end)}` : undefined },
      { label: "Achieved", value: against, kind: "money", note: "bills before GST, less credit notes" },
      { label: "Reached", value: ratio(against, target) ?? 0, kind: "pct" },
      { label: "Whole Company", value: add(data, (r) => r.achieved), kind: "money", note: "with orders under no target" },
      { label: "Incentive Paid", value: add(rows, (r) => Number(r.paid ?? 0)), kind: "money" },
      { label: "Not Decided", value: open.length, kind: "num", note: "months above target" },
      ...(owed ? [{ label: "To Recover", value: owed, kind: "money" as const, note: "after credit notes" }] : []),
    ].filter((x) => !(f.csm && x.label === "Whole Company")) as Book["figures"],
    groups: [top, ...quarterGroups],
  };
}

const MONTH_END = (m: string) => new Date(Date.parse(`${addMonths(m, 1)}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * One month's meeting sheet. Billing, credit notes and wastage are of that month; money to collect,
 * work to bill, second copies and GRNs are as they stand today, which is what the meeting is about.
 */
export async function reviewBook(month: string, f: RegisterFilters): Promise<Book> {
  const today = todayIst();
  const scope = f.csm ? { created_by: f.csm } : {};
  const copiesTo = new Date(`${month}-21T00:00:00+05:30`);
  const [figures, bills, owed, unbilled, wasted, papers, lists, top] = await Promise.all([
    targetMonths([month], f.csm),
    billsIn(monthSpan(month), scope),
    receivables(f),
    unbilledWork(f),
    wastageReport(parseRange({ from: `${month}-01`, to: MONTH_END(month) }), { csm: f.csm } as never),
    prisma.invoice.findMany({
      where: { is_cash: false, order: { merged_into_id: null, ...scope }, OR: [{ second_copy_on: null }, { grn_needed: true, grn_received_on: null }] },
      select: { bill_amount: true, tax_amount: true, credit_amount: true, credit_tax: true, billing_date: true, created_at: true, second_copy_on: true, grn_needed: true, grn_received_on: true, order: { select: { id: true, created_by: true, client_name: true } } },
    }),
    clientLists(f.csm),
    topGroup(month, month, f.csm),
  ]);
  await nameCashCustomers(papers, (p) => p.order);
  type Sheet = { rows: { order_id: number; client: string; to_receive: number; invoice_date: string; left_to_bill: number; days: number; sft: number }[] };
  const money_ = (owed.data as unknown as Sheet).rows, work = (unbilled.data as unknown as Sheet).rows, waste = (wasted.data as unknown as Sheet).rows;
  const makers = new Map((await prisma.order.findMany({ where: { id: { in: [...new Set([...money_, ...work, ...waste].map((r) => r.order_id))] } }, select: { id: true, created_by: true } })).map((o) => [o.id, o.created_by]));

  // The people of the target report; everyone else's work is the company's own row.
  const people = new Map(figures.flatMap((r) => (r.user_id ? [[r.user_id, r.name] as const] : [])));
  type Line = { csm: number | 0; client: string; billed: number; credit: number; outstanding: number; oldest: number | null; pending: number; pending_qty: number; pending_age: number | null; pending30: number; wastage: number; copies: number; grn: number; grn_amount: number };
  const lines = new Map<string, Line>();
  const at = (maker: number | null | undefined, client: string): Line => {
    const csm = maker && people.has(maker) ? maker : 0;
    const key = `${csm}|${client.trim().toLowerCase()}`;
    const have = lines.get(key);
    if (have) return have;
    const made: Line = { csm, client, billed: 0, credit: 0, outstanding: 0, oldest: null, pending: 0, pending_qty: 0, pending_age: null, pending30: 0, wastage: 0, copies: 0, grn: 0, grn_amount: 0 };
    lines.set(key, made);
    return made;
  };
  const older = (a: number | null, b: number) => (a === null ? b : Math.max(a, b));
  for (const b of bills) {
    const l = at(b.csm, b.client);
    l.billed = round2(l.billed + b.billed);
    l.credit = round2(l.credit + b.credit);
  }
  for (const r of money_) {
    const l = at(makers.get(r.order_id), r.client);
    l.outstanding = round2(l.outstanding + r.to_receive);
    l.oldest = older(l.oldest, daysFrom(r.invoice_date, today));
  }
  for (const r of work) {
    const l = at(makers.get(r.order_id), r.client);
    l.pending = round2(l.pending + r.left_to_bill);
    l.pending_qty++;
    l.pending_age = older(l.pending_age, r.days);
    if (r.days > 30) l.pending30 = round2(l.pending30 + r.left_to_bill);
  }
  for (const r of waste) {
    const l = at(makers.get(r.order_id), r.client);
    l.wastage = round2(l.wastage + r.sft);
  }
  for (const p of papers) {
    const on = p.billing_date ?? p.created_at;
    const left = round2(Number(p.bill_amount) + Number(p.tax_amount) - Number(p.credit_amount) - Number(p.credit_tax));
    if (left < 0.01) continue;
    if (!p.second_copy_on && on < copiesTo) at(p.order.created_by, p.order.client_name).copies++;
    if (p.grn_needed && !p.grn_received_on && Date.now() - on.getTime() > 30 * 86_400_000) {
      const l = at(p.order.created_by, p.order.client_name);
      l.grn++;
      l.grn_amount = round2(l.grn_amount + left);
    }
  }

  const all = [...lines.values()];
  const nameOf = (id: number) => (id ? people.get(id)! : HOUSE_NAME);
  const rank = (id: number) => (id ? nameOf(id) : "\uffff");
  const shared: Col[] = [
    money("outstanding", "Total Outstanding", 18), { key: "oldest", head: "Highest Outstanding Ageing (Days)", kind: "age", w: 13 },
  ];
  const cols: Col[] = [
    SNO, CSM, { key: "client", head: "Client Name", kind: "text", w: 32 }, money("billed", "Month Billed Amount", 18), money("credit", "Credit Note Amount", 16),
    money("turnover", "Turnover After Credit Notes", 18, { f: (_, a) => `${a("billed")}-${a("credit")}` }), ...shared, num("pending_qty", "Pending Bills To Submit", 11), { key: "pending_age", head: "Highest Pending Bills Ageing (Days)", kind: "age", w: 13 },
    money("pending", "Pending To Submit Bills", 18), money("pending30", "Pending Above 30 Days", 18), num("wastage", "Wastage (Sft)", 11), num("copies", "Pending 2nd Copies", 11), num("grn", "Pending GRN Above 30 Days", 12), money("grn_amount", "Pending GRN Amount", 17),
  ];
  const empty = "Nothing to review for this month.";
  const bands = [31, 61, 91];
  const detailed: View = {
    cols, bands, empty,
    rows: all.sort((a, b) => rank(a.csm).localeCompare(rank(b.csm)) || b.outstanding - a.outstanding || b.billed - a.billed).map(({ csm, ...l }, n) => ({ closed: null, sno: n + 1, csm: nameOf(csm), ...l, turnover: round2(l.billed - l.credit) })),
    stack: [{ keys: ["client", "csm", "sno"], w: 18 }, { keys: ["turnover", "billed", "credit"], w: 16 }, { keys: ["outstanding", "oldest"], w: 14 }, { keys: ["pending", "pending_qty", "pending_age", "pending30"], w: 18 }, { keys: ["wastage"], w: 11 }, { keys: ["copies"], w: 10 }, { keys: ["grn", "grn_amount"], w: 13 }],
  };

  const groups = [...people.keys(), 0].map((id) => {
    const mine = all.filter((l) => l.csm === id);
    const row = figures.find((r) => (id ? r.user_id === id : r.user_id === null && r.name === HOUSE_NAME));
    const oldest = mine.filter((l) => l.oldest !== null).sort((a, b) => b.oldest! - a.oldest!)[0];
    const waiting = mine.filter((l) => l.pending_age !== null).sort((a, b) => b.pending_age! - a.pending_age!)[0];
    const billed = row?.billed ?? add(mine, (l) => l.billed), credit = row?.credit ?? add(mine, (l) => l.credit);
    const active = mine.filter((l) => l.billed > 0).length;
    const list = id ? lists.get(id) : undefined;
    const billedTo = new Set(mine.filter((l) => l.billed > 0).map((l) => l.client.trim().toLowerCase()));
    return {
      id, used: mine.length > 0 || !!row,
      row: {
        closed: null, csm: nameOf(id), month: monthLabel(month), billed, credit, turnover: round2(billed - credit), outstanding: add(mine, (l) => l.outstanding), oldest: oldest?.oldest ?? null, oldest_client: oldest?.client ?? "",
        pending_qty: add(mine, (l) => l.pending_qty), pending_age: waiting?.pending_age ?? null, pending_client: waiting?.client ?? "", pending30: add(mine, (l) => l.pending30), wastage: add(mine, (l) => l.wastage),
        copies: add(mine, (l) => l.copies), grn: add(mine, (l) => l.grn), grn_amount: add(mine, (l) => l.grn_amount), active, inactive: list ? [...list.keys()].filter((c) => !billedTo.has(c)).length : null,
      } satisfies Row,
    };
  }).filter((g) => g.used).sort((a, b) => rank(a.id).localeCompare(rank(b.id)));
  const find = (key: string) => cols.find((c) => c.key === key)!;
  const simpleCols: Col[] = [
    SNO, { ...CSM, head: "Admin Name" }, { key: "month", head: "Month", kind: "text", w: 12 }, { ...find("billed"), head: "Billing Amount" }, find("credit"), find("turnover"), find("outstanding"), find("oldest"), { key: "oldest_client", head: "Highest Ageing Client", kind: "text", w: 28 },
    find("pending_qty"), find("pending_age"), { key: "pending_client", head: "Oldest Pending Company", kind: "text", w: 28 }, find("pending30"), find("wastage"), { ...find("copies"), head: "Pending 2nd Copies Up To 20th" }, find("grn"), find("grn_amount"), num("active", "Active Clients", 10), num("inactive", "Inactive Clients", 10),
  ];
  const simple: View = {
    cols: simpleCols, rows: groups.map((g, n) => ({ sno: n + 1, ...g.row })), bands, empty,
    stack: [{ keys: ["csm", "month", "sno"], w: 12 }, { keys: ["turnover", "billed", "credit"], w: 15 }, { keys: ["outstanding", "oldest", "oldest_client"], w: 15 }, { keys: ["pending30", "pending_qty", "pending_age", "pending_client"], w: 17 }, { keys: ["wastage"], w: 11 }, { keys: ["copies"], w: 10 }, { keys: ["grn", "grn_amount"], w: 10 }, { keys: ["active", "inactive"], w: 10 }],
  };
  const total = (key: string) => add(simple.rows, (r) => Number(r[key] ?? 0));
  return {
    title: "CSM Monthly Review", simple, detailed,
    figures: [
      { label: "Turnover", value: total("turnover"), kind: "money", note: `${monthLabel(month)}, after credit notes` },
      { label: "Credit Notes", value: total("credit"), kind: "money" },
      { label: "Outstanding", value: total("outstanding"), kind: "money", note: "today" },
      { label: "Pending Above 30 Days", value: total("pending30"), kind: "money", note: "work not billed yet" },
      { label: "Wastage", value: total("wastage"), kind: "num", note: "sft" },
      { label: "Pending 2nd Copies", value: total("copies"), kind: "num", note: `bills up to 20 ${monthLabel(month)}` },
      { label: "Pending GRN", value: total("grn"), kind: "num", note: "above 30 days" },
    ],
    groups: [top, groupBy("Outstanding By Client", "Client Name", detailed, "client", ["outstanding", "pending"])],
  };
}
