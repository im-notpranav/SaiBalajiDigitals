import type { Response } from "express";
import type { Book, View } from "../services/books";
import type { Sheet } from "../services/styled-xlsx";
import { acrossBranches } from "./branch-scope";
import { prisma } from "./prisma";

/**
 * Which branch an order is of, shown to head office once a second branch is open (owner,
 * 2026-12-29). Bills, payment requests, approvals, jobs and reports all name their order by
 * `order_no`, so the tag is added in one place: every JSON reply, set up in `authenticate`, and
 * every Excel sheet with an order column.
 */
interface Tag {
  name: string;
  code: string;
}

/**
 * Whether more than one branch is open. Every reply with an order number asks this, so the answer
 * is kept for a minute; opening or closing a branch forgets it at once (`forgetBranchCount`).
 */
let branchCount: { at: number; many: Promise<boolean> } | null = null;
export const forgetBranchCount = () => (branchCount = null);
export function manyBranches(): Promise<boolean> {
  const read = () => prisma.branch.count({ where: { is_active: true } }).then((n) => n > 1);
  // The tests open and close branches straight in the database.
  if (process.env.NODE_ENV === "test") return read();
  if (!branchCount || Date.now() - branchCount.at > 60_000) {
    const many = read();
    branchCount = { at: Date.now(), many };
    many.catch(() => (branchCount = null));
  }
  return branchCount.many;
}

/** The branches of these orders by order number; empty while one branch is open. */
export async function branchesOfOrders(numbers: Iterable<string>): Promise<Map<string, Tag>> {
  const wanted = [...new Set(numbers)].filter(Boolean);
  if (!wanted.length || !(await manyBranches())) return new Map();
  const found: { order_no: string; branch: Tag | null }[] = [];
  // PostgreSQL takes a limited number of values in one query.
  for (let i = 0; i < wanted.length; i += 10_000)
    found.push(...(await acrossBranches(() => prisma.order.findMany({ where: { order_no: { in: wanted.slice(i, i + 10_000) } }, select: { order_no: true, branch: { select: { name: true, code: true } } } }))));
  return new Map(found.flatMap((o) => (o.branch ? [[o.order_no, o.branch] as const] : [])));
}

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function orderNumbers(v: unknown, into: Set<string>) {
  if (Array.isArray(v)) for (const x of v) orderNumbers(x, into);
  else if (isPlain(v)) {
    if (typeof v.order_no === "string" && !("branch" in v)) into.add(v.order_no);
    for (const x of Object.values(v)) if (x && typeof x === "object") orderNumbers(x, into);
  }
}

/** The reply with `branch` beside each `order_no`. Copied, because a remembered reply is one object for everyone. */
function tagged(v: unknown, tags: Map<string, Tag>): unknown {
  if (Array.isArray(v)) return v.map((x) => tagged(x, tags));
  if (!isPlain(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = x && typeof x === "object" ? tagged(x, tags) : x;
  const tag = typeof v.order_no === "string" && !("branch" in v) ? tags.get(v.order_no) : undefined;
  if (tag) out.branch = tag;
  return out;
}

/** From here on, this reply says which branch each of its orders is of. */
export function tagBranchesIn(res: Response) {
  const send = res.json.bind(res);
  res.json = (body: unknown) => {
    const numbers = new Set<string>();
    if (res.statusCode === 200) orderNumbers(body, numbers);
    if (!numbers.size) return send(body);
    branchesOfOrders(numbers).then(
      (tags) => send(tags.size ? tagged(body, tags) : body),
      (err) => {
        // The list matters more than its tags.
        console.error("tagBranches", err);
        send(body);
      },
    );
    return res;
  };
}

const ORDER_HEADS = ["Order No", "Order no", "Order"];

/** Rows for a plain sheet, with a Branch column after the order's number. */
export async function withBranchRows(rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  const head = ORDER_HEADS.find((h) => rows[0] && h in rows[0]);
  if (!head || "Branch" in rows[0]!) return rows;
  const tags = await branchesOfOrders(rows.map((r) => String(r[head] ?? "")));
  if (!tags.size) return rows;
  return rows.map((r) => Object.fromEntries(Object.entries(r).flatMap(([k, v]) => (k === head ? [[k, v], ["Branch", tags.get(String(v))?.name ?? ""]] : [[k, v]]))));
}

/**
 * The same for a report in the owner's own format. Only its file: the page has its own tag. The Order
 * Register has it as the last column (owner, 2026-12-30), where his own macros and filters expect no new one.
 */
export async function withBranchBook(book: Book, last = false): Promise<Book> {
  const tags = await branchesOfOrders(book.detailed.rows.map((r) => String(r.order_no ?? "")));
  if (!tags.size) return book;
  const column = { key: "branch", head: "Branch", kind: "text" as const, w: 14 };
  const put = (v: View): View => ({
    ...v,
    cols: last ? [...v.cols, column] : v.cols.flatMap((c) => (c.key === "order_no" ? [c, column] : [c])),
    rows: v.rows.map((r) => ({ ...r, branch: tags.get(String(r.order_no))?.name ?? "" })),
  });
  return { ...book, simple: put(book.simple), detailed: put(book.detailed) };
}

/** The same for the registers' sheets. */
export async function withBranchSheets(sheets: Sheet[], last = false): Promise<Sheet[]> {
  const columns = sheets.map((s) => s.head.indexOf("Order No"));
  const tags = await branchesOfOrders(sheets.flatMap((s, i) => (columns[i]! < 0 ? [] : s.rows.map((r) => String(r[columns[i]!])))));
  if (!tags.size) return sheets;
  return sheets.map((s, i) => {
    const order = columns[i]! + 1;
    if (!order) return s;
    const at = last ? s.head.length : order;
    const put = <T>(xs: T[], x: T) => [...xs.slice(0, at), x, ...xs.slice(at)];
    return {
      ...s,
      head: put(s.head, "Branch"),
      widths: put(s.widths, 14),
      left: s.left.map((n) => (n >= at ? n + 1 : n)),
      rows: s.rows.map((r) => put(r, tags.get(String(r[order - 1]))?.name ?? "")),
      ...(s.total ? { total: put(s.total, "") } : {}),
    };
  });
}
