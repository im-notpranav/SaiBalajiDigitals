import { clientCsms, csmShown } from "../utils/client-owner";
import { Request, Response } from "express";
import { SHARED_CASH_NAME } from "../utils/cash-customer";
import { prisma } from "../utils/prisma";

export interface CashCustomerRow {
  key: string;
  name: string;
  phone: string | null;
  area: string | null;
  orders: number;
  last_order: { id: number; order_no: string; date: Date } | null;
  /** The CSMs who raised the orders, or the CSM of one saved as a client. */
  csms: string[];
  /** Set for one saved as a client of its own, before every CSM shared "Cash Customer". */
  client_id: number | null;
  is_active: boolean;
}

/**
 * GET /api/master-library/cash-customers — the admin's list of cash customers, apart from the
 * clients (owner, 2026-12-29). The people typed on "Cash Customer" orders, one row for each phone
 * number with the latest name and area, and the cash customers saved as clients before that.
 */
export const listCashCustomers = async (_req: Request, res: Response) => {
  try {
    const orderSelect = { id: true, order_no: true, date: true, creator_name: true } as const;
    const [typed, saved] = await Promise.all([
      prisma.orderCashCustomer.findMany({
        where: { order: { merged_into_id: null } },
        select: { name: true, phone: true, area: true, order: { select: orderSelect } },
        orderBy: { order_id: "desc" },
      }),
      prisma.client.findMany({
        where: { is_cash: true, NOT: { name: { equals: SHARED_CASH_NAME, mode: "insensitive" } } },
        select: { id: true, name: true, contact_number: true, address: true, is_active: true, ...clientCsms },
      }),
    ]);
    // By name, as every cash check does: the oldest orders carry no client id.
    const theirs = saved.length
      ? await prisma.order.findMany({
          where: { merged_into_id: null, client_name: { in: saved.map((c) => c.name), mode: "insensitive" } },
          select: { ...orderSelect, client_name: true },
          orderBy: { id: "desc" },
        })
      : [];

    const people = new Map<string, CashCustomerRow>();
    for (const t of typed) {
      const { creator_name, ...order } = t.order;
      const row = people.get(t.phone);
      if (!row) {
        people.set(t.phone, { key: `phone-${t.phone}`, name: t.name, phone: t.phone, area: t.area, orders: 1, last_order: order, csms: [creator_name], client_id: null, is_active: true });
        continue;
      }
      row.orders++;
      if (!row.csms.includes(creator_name)) row.csms.push(creator_name);
    }
    const byClient = new Map<string, typeof theirs>();
    for (const o of theirs) {
      const key = o.client_name.toLowerCase();
      byClient.set(key, [...(byClient.get(key) ?? []), o]);
    }
    const old = saved.map((c): CashCustomerRow => {
      const orders = byClient.get(c.name.toLowerCase()) ?? [];
      const last = orders[0];
      return {
        key: `client-${c.id}`, name: c.name, phone: c.contact_number, area: c.address, orders: orders.length,
        last_order: last ? { id: last.id, order_no: last.order_no, date: last.date } : null,
        csms: csmShown(c) ? [csmShown(c)!.name] : [...new Set(orders.map((o) => o.creator_name))],
        client_id: c.id, is_active: c.is_active,
      };
    });
    const customers = [...people.values(), ...old].sort(
      (a, b) => (b.last_order?.id ?? 0) - (a.last_order?.id ?? 0) || a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
    );
    return res.status(200).json({ customers });
  } catch (err) {
    console.error("[cash-customers] list:", err);
    return res.status(500).json({ message: "Something went wrong. Please try again." });
  }
};
