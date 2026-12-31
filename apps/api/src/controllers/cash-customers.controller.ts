import { clientCsms, csmShown } from "../utils/client-owner";
import type { Prisma } from "@prisma/client";
import { Request, Response } from "express";
import { z } from "zod";
import { SHARED_CASH_NAME } from "../utils/cash-customer";
import { prisma } from "../utils/prisma";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { cashCustomerSchema } from "../utils/validators";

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

const GONE = "This cash customer was changed or moved already. Reload and try again.";
/** A customer may have many orders, each one logged by its trigger. */
const LONG_TX = { timeout: 60_000, maxWait: 10_000 };

/** Every order of the person on this one: the same phone number, as the list groups them. */
async function ordersOfPerson(tx: Prisma.TransactionClient, orderId: number) {
  if (!Number.isInteger(orderId) || orderId < 1) return [];
  const one = await tx.orderCashCustomer.findUnique({ where: { order_id: orderId }, select: { phone: true } });
  if (!one) return [];
  return tx.orderCashCustomer.findMany({ where: { phone: one.phone }, select: { order_id: true, name: true, phone: true, area: true }, orderBy: { order_id: "desc" } });
}

/**
 * PATCH /api/master-library/cash-customers/:orderId {name, phone, area} — the admin corrects a cash
 * customer, named by any of their orders, on every order they have (owner, 2026-12-31).
 */
export const updateCashCustomer = async (req: Request, res: Response) => {
  try {
    const parsed = cashCustomerSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const next = parsed.data;
    const user = req.user!;
    const orderId = Number(req.params.orderId);
    const orders = await prisma.$transaction(async (tx) => {
      const rows = await ordersOfPerson(tx, orderId);
      if (!rows.length) return 0;
      await tx.orderCashCustomer.updateMany({ where: { order_id: { in: rows.map((r) => r.order_id) } }, data: next });
      await tx.auditLog.create({
        data: { table_name: "OrderCashCustomer", record_id: orderId, action: "UPDATE", changed_by: user.id, user_name: user.username, old_data: { orders: rows }, new_data: next },
      });
      return rows.length;
    }, LONG_TX);
    if (!orders) return res.status(404).json({ message: GONE });
    return res.status(200).json({ orders });
  } catch (err) {
    console.error("[cash-customers] update:", err);
    return res.status(500).json({ message: "Something went wrong. Please try again." });
  }
};

/**
 * POST /api/master-library/cash-customers/:orderId/move {client_id} — the cash customer becomes a
 * client: every order they have moves to it (owner, 2026-12-31). Bills and payments stay as they
 * are; an order with no bill yet is billed the client's way. Who the orders were for is kept in the
 * audit log.
 */
export const moveCashCustomer = async (req: Request, res: Response) => {
  try {
    const parsed = z.object({ client_id: z.number().int().positive() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Pick the client to move to." });
    const user = req.user!;
    const orderId = Number(req.params.orderId);
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      // Holds off the client being renamed, merged or deleted meanwhile.
      await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${parsed.data.client_id} FOR UPDATE`;
      const client = await tx.client.findUnique({ where: { id: parsed.data.client_id }, select: { id: true, name: true, is_cash: true, is_active: true } });
      if (!client) return { status: 404, message: "That client was not found. It may have been merged or removed." };
      if (client.is_cash) return { status: 409, message: `"${client.name}" is a cash customer. Pick a client.` };
      if (!client.is_active) return { status: 409, message: `"${client.name}" is archived. Restore it first.` };
      const rows = await ordersOfPerson(tx, orderId);
      if (!rows.length) return { status: 404, message: GONE };
      const ids = rows.map((r) => r.order_id);
      await tx.order.updateMany({ where: { id: { in: ids } }, data: { client_id: client.id, client_name: client.name } });
      await tx.orderCashCustomer.deleteMany({ where: { order_id: { in: ids } } });
      await tx.auditLog.create({
        data: { table_name: "OrderCashCustomer", record_id: orderId, action: "MOVE", changed_by: user.id, user_name: user.username, old_data: { orders: rows }, new_data: { client_id: client.id, client: client.name } },
      });
      return { client: client.name, orders: ids.length };
    }, LONG_TX);
    if (result.status) return res.status(result.status).json({ message: result.message });
    return res.status(200).json(result);
  } catch (err) {
    console.error("[cash-customers] move:", err);
    return res.status(500).json({ message: "Something went wrong. Please try again." });
  }
};
