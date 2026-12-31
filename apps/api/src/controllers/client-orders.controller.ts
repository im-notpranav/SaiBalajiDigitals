import type { Request, Response } from "express";
import { isSharedCash, SHARED_CASH_NAME } from "../utils/cash-customer";
import { CLOSED_STATUSES } from "../utils/order-status";
import { prisma } from "../utils/prisma";
import { istDay } from "../utils/report-range";

interface ClientOrdersRow {
  /** c<client id>, o<an order id of a cash customer>, or n:<name> of a client not in the Master Library. */
  key: string;
  name: string;
  code: string | null;
  is_cash: boolean;
  /** A cash customer's own number and area. */
  phone: string | null;
  area: string | null;
  orders: number;
  open: number;
  last: string | null;
}

/**
 * GET /api/reports/client-orders (owner, 2026-12-31): every client and cash customer with how many
 * orders they made. One of them opens as the Order Register of that client alone, `?who=<key>`.
 */
export const listClientOrders = async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "ADMIN") return res.status(403).json({ message: "You don't have access to this report." });
    const [clients, orders] = await Promise.all([
      prisma.client.findMany({ select: { id: true, name: true, code: true, is_cash: true, is_active: true, contact_number: true, address: true } }),
      prisma.order.findMany({
        where: { is_general: false },
        select: { id: true, client_name: true, date: true, status: true, cashCustomer: { select: { name: true, phone: true, area: true } } },
        orderBy: { id: "desc" },
      }),
    ]);
    const rows = new Map<string, ClientOrdersRow>();
    const byName = new Map<string, string>();
    for (const c of clients) {
      const key = `c${c.id}`;
      byName.set(c.name.trim().toLowerCase(), key);
      if (c.is_active || isSharedCash(c.name)) rows.set(key, { key, name: c.name, code: c.code, is_cash: c.is_cash, phone: c.is_cash ? c.contact_number : null, area: c.is_cash ? c.address : null, orders: 0, open: 0, last: null });
    }
    const archived = new Map(clients.filter((c) => !c.is_active).map((c) => [`c${c.id}`, c]));
    const people = new Map<string, string>();
    const count = (row: ClientOrdersRow, o: (typeof orders)[number]) => {
      const day = istDay(o.date);
      row.orders++;
      if (!(CLOSED_STATUSES as string[]).includes(o.status)) row.open++;
      if (!row.last || day > row.last) row.last = day;
    };
    for (const o of orders) {
      const name = o.client_name.trim();
      const key = byName.get(name.toLowerCase()) ?? `n:${name.toLowerCase()}`;
      let row = rows.get(key);
      if (!row) {
        const c = archived.get(key);
        row = { key: c ? key : `n:${name}`, name: c?.name ?? name, code: c?.code ?? null, is_cash: c?.is_cash ?? false, phone: null, area: null, orders: 0, open: 0, last: null };
        rows.set(key, row);
      }
      count(row, o);
      if (!o.cashCustomer || !isSharedCash(name)) continue;
      // One row for each phone number, with the latest name and area, as the Cash Customers list has it.
      const mine = people.get(o.cashCustomer.phone) ?? `o${o.id}`;
      people.set(o.cashCustomer.phone, mine);
      const person = rows.get(mine) ?? { key: mine, name: o.cashCustomer.name, code: null, is_cash: true, phone: o.cashCustomer.phone, area: o.cashCustomer.area, orders: 0, open: 0, last: null };
      rows.set(mine, person);
      count(person, o);
    }
    const list = [...rows.values()].map((r) => (isSharedCash(r.name) && r.key.startsWith("c") ? { ...r, name: `All ${SHARED_CASH_NAME}s` } : r));
    return res.json({ clients: list.sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)) });
  } catch (err) {
    console.error("Client orders error:", err);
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
