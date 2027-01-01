import type { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { orderWhere } from "../services/registers";
import { isSharedCash, SHARED_CASH_NAME } from "../utils/cash-customer";
import { isClosed } from "../utils/order-status";
import { computeTotals } from "../utils/order-totals";
import { prisma } from "../utils/prisma";
import { istDay, round2 } from "../utils/report-range";

/**
 * How many orders, and their value without tax, as on the order itself. Closed is the rest of the
 * two: all less open. A cancelled order is among the closed ones, and its value counts nowhere
 * (owner, 2027-01-01).
 */
interface OrderCounts {
  orders: number;
  open: number;
  cancelled: number;
  amount: number;
  open_amount: number;
}
const noOrders = (): OrderCounts => ({ orders: 0, open: 0, cancelled: 0, amount: 0, open_amount: 0 });

/** What an order's value is worked out from. */
const COUNTED = {
  id: true,
  status: true,
  cancelled_at: true,
  items: { select: { amount: true, remarks: true, remarks_confirmed: true, adjustment_amount: true, original_amount: true, redo_kind: true, redo_state: true } },
  adjustments: { where: { status: "Approved" }, select: { type: true, amount: true, status: true } },
} satisfies Prisma.OrderSelect;
type Counted = Prisma.OrderGetPayload<{ select: typeof COUNTED }>;

const orderValue = (o: Counted) => (o.cancelled_at ? 0 : computeTotals(o.items, o.adjustments).total_amount);
function countIn(row: OrderCounts, o: Counted, value: number) {
  row.orders++;
  row.amount = round2(row.amount + value);
  if (o.cancelled_at) row.cancelled++;
  if (isClosed(o.status)) return;
  row.open++;
  row.open_amount = round2(row.open_amount + value);
}

interface ClientOrdersRow extends OrderCounts {
  /** c<client id>, o<an order id of a cash customer>, or n:<name> of a client not in the Master Library. */
  key: string;
  name: string;
  code: string | null;
  is_cash: boolean;
  /** A cash customer's own number and area. */
  phone: string | null;
  area: string | null;
  last: string | null;
  /** The shared cash client: each cash customer below is counted in it too. */
  all_cash: boolean;
}

/**
 * GET /api/reports/client-orders (owner, 2026-12-31): every client and cash customer with how many
 * orders they made and what those are worth. One of them opens as the Order Register of that client
 * alone, `?who=<key>`. The Admin and the Operations Head only, who see every order's amount.
 */
export const listClientOrders = async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "ADMIN") return res.status(403).json({ message: "You don't have access to this report." });
    const [clients, orders] = await Promise.all([
      prisma.client.findMany({ select: { id: true, name: true, code: true, is_cash: true, is_active: true, contact_number: true, address: true } }),
      prisma.order.findMany({
        where: { is_general: false },
        select: { ...COUNTED, client_name: true, date: true, cashCustomer: { select: { name: true, phone: true, area: true } } },
        orderBy: { id: "desc" },
      }),
    ]);
    const rows = new Map<string, ClientOrdersRow>();
    const byName = new Map<string, string>();
    for (const c of clients) {
      const key = `c${c.id}`;
      byName.set(c.name.trim().toLowerCase(), key);
      if (c.is_active || isSharedCash(c.name)) rows.set(key, { key, name: c.name, code: c.code, is_cash: c.is_cash, phone: c.is_cash ? c.contact_number : null, area: c.is_cash ? c.address : null, ...noOrders(), last: null, all_cash: isSharedCash(c.name) });
    }
    const archived = new Map(clients.filter((c) => !c.is_active).map((c) => [`c${c.id}`, c]));
    const people = new Map<string, string>();
    const count = (row: ClientOrdersRow, o: (typeof orders)[number], value: number) => {
      const day = istDay(o.date);
      countIn(row, o, value);
      if (!row.last || day > row.last) row.last = day;
    };
    for (const o of orders) {
      const name = o.client_name.trim();
      const value = orderValue(o);
      const key = byName.get(name.toLowerCase()) ?? `n:${name.toLowerCase()}`;
      let row = rows.get(key);
      if (!row) {
        const c = archived.get(key);
        row = { key: c ? key : `n:${name}`, name: c?.name ?? name, code: c?.code ?? null, is_cash: c?.is_cash ?? false, phone: null, area: null, ...noOrders(), last: null, all_cash: isSharedCash(name) };
        rows.set(key, row);
      }
      count(row, o, value);
      if (!o.cashCustomer || !isSharedCash(name)) continue;
      // One row for each phone number, with the latest name and area, as the Cash Customers list has it.
      const mine = people.get(o.cashCustomer.phone) ?? `o${o.id}`;
      people.set(o.cashCustomer.phone, mine);
      const person = rows.get(mine) ?? { key: mine, name: o.cashCustomer.name, code: null, is_cash: true, phone: o.cashCustomer.phone, area: o.cashCustomer.area, ...noOrders(), last: null, all_cash: false };
      rows.set(mine, person);
      count(person, o, value);
    }
    const list = [...rows.values()].map((r) => (isSharedCash(r.name) && r.key.startsWith("c") ? { ...r, name: `All ${SHARED_CASH_NAME}s` } : r));
    return res.json({ clients: list.sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)) });
  } catch (err) {
    console.error("Client orders error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/reports/client-orders/one?who=<key>: the same figures for one client, over all their orders, and which of those were cancelled. */
export const oneClientOrders = async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "ADMIN") return res.status(403).json({ message: "You don't have access to this report." });
    const who = typeof req.query.who === "string" ? req.query.who.slice(0, 200) : "";
    const of = who ? await whoIs(who) : null;
    if (!of) return res.status(400).json({ message: "This client is no longer in the list. Go back and pick them again." });
    const orders = await prisma.order.findMany({ where: { ...orderWhere(of), is_general: false }, select: COUNTED });
    const counts = noOrders();
    for (const o of orders) countIn(counts, o, orderValue(o));
    return res.json({ counts, cancelled_ids: orders.filter((o) => o.cancelled_at).map((o) => o.id) });
  } catch (err) {
    console.error("One client's orders error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Whose orders `?who=` asks for, or null when there is no such client. */
export async function whoIs(who: string): Promise<{ client?: string; phone?: string; label: string } | null> {
  if (who.startsWith("n:")) return { client: who.slice(2), label: who.slice(2) };
  const id = Number(who.slice(1));
  if (!/^[co]\d{1,9}$/.test(who)) return null;
  if (who[0] === "o") {
    const person = await prisma.orderCashCustomer.findUnique({ where: { order_id: id }, select: { name: true, phone: true } });
    return person && { phone: person.phone, label: person.name };
  }
  const client = await prisma.client.findUnique({ where: { id }, select: { name: true } });
  return client && { client: client.name, label: isSharedCash(client.name) ? `All ${SHARED_CASH_NAME}s` : client.name };
}
