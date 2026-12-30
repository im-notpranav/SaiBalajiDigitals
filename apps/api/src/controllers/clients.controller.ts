import { ownedBy } from "../utils/client-owner";
import type { Prisma } from "@prisma/client";
import { Request, Response } from "express";
import { notPaid } from "../utils/bill-unpaid";
import { prisma } from "../utils/prisma";
import { clientsShownTo, ownersOf } from "../utils/client-owner";
import { notifyRole } from "../services/notifications.service";
import { refreshDrafts } from "../services/upload-drafts";
import { linePoClients } from "../utils/line-po";
import { SHARED_CASH_NAME } from "../utils/cash-customer";
import { shortNameMap } from "../utils/client-short-names";

/** How many names a pick-list shows at a time. Typing narrows it. */
const PICK_LIMIT = 500;

/**
 * GET /api/clients?q= — the client pick-list on orders. Only the admin adds clients (Master
 * Library), and the list runs A to Z by the name shown. A CSM sees only the clients they may open
 * orders for: their own, those they back up, and clients with no CSM. Their own archived clients
 * stay in it, marked: an order makes one active again (owner, 2026-12-25).
 * Typing matches the full name, the short name or the code ("Samsung" finds "Cheil India Pvt
 * Ltd"); the order always takes the full name. `options` carries each short name beside it.
 */
export const searchClients = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || "").trim().slice(0, 100);
    const user = req.user!;
    const has = { contains: q, mode: "insensitive" as const };
    const found = await prisma.client.findMany({
      where: {
        AND: [
          ...(q ? [{ OR: [{ name: has }, { short_name: has }, { code: has }] }] : []),
          user.role === "CSM" ? clientsShownTo(user.id, req.query.standard === "1") : { is_active: true },
          // A new cash order is for the one client every CSM shares; those saved one by one are the admin's list.
          ...(req.query.standard === "1" ? [{ OR: [{ is_cash: false }, { name: { equals: SHARED_CASH_NAME, mode: "insensitive" as const } }] }] : []),
        ],
      },
      select: { name: true, short_name: true, is_active: true },
    });
    // By the name the list shows, which is the short one: sorted here, before the cut.
    const label = (c: { name: string; short_name: string | null }) => c.short_name?.trim() || c.name;
    const clients = found.sort((a, b) => label(a).localeCompare(label(b), "en", { sensitivity: "base", numeric: true })).slice(0, PICK_LIMIT);
    return res.status(200).json({
      clients: clients.map((c) => c.name),
      options: clients.map((c) => ({ name: c.name, short_name: c.short_name, archived: !c.is_active })),
    });
  } catch (error) {
    console.error("Error searching clients:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/clients/mine — a CSM's own clients, archived ones too, with what is still open on each. */
export const myClients = async (req: Request, res: Response) => {
  try {
    const clients = await prisma.client.findMany({
      where: { ...ownedBy(req.user!.id), is_cash: false },
      select: { id: true, code: true, name: true, short_name: true, contact_person: true, contact_number: true, is_active: true },
      orderBy: { name: "asc" },
    });
    const names = new Set(clients.map((c) => c.name.toLowerCase()));
    const [orders, bills] = await Promise.all([
      prisma.order.groupBy({ by: ["client_name"], where: { status: { notIn: ["Completed", "PaymentReceived"] }, merged_into_id: null }, _count: { _all: true } }),
      prisma.invoice.findMany({ where: { ...notPaid(), order: { status: { not: "Completed" } } }, select: { order: { select: { client_name: true } } } }),
    ]);
    const openOrders = new Map<string, number>();
    const unpaid = new Map<string, number>();
    const add = (m: Map<string, number>, name: string, n: number) => {
      const key = name.toLowerCase();
      if (names.has(key)) m.set(key, (m.get(key) ?? 0) + n);
    };
    for (const o of orders) add(openOrders, o.client_name, o._count._all);
    for (const b of bills) add(unpaid, b.order.client_name, 1);
    return res.status(200).json({
      clients: clients.map((c) => ({ ...c, open_orders: openOrders.get(c.name.toLowerCase()) ?? 0, unpaid_bills: unpaid.get(c.name.toLowerCase()) ?? 0 })),
    });
  } catch (error) {
    console.error("Error listing a CSM's clients:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Everything open on a client that stops its CSM archiving it: orders not closed, bills not paid. */
export async function openWorkOf(tx: Prisma.TransactionClient, name: string) {
  const mine = { client_name: { equals: name, mode: "insensitive" as const } };
  const orders = await tx.order.count({ where: { ...mine, status: { notIn: ["Completed", "PaymentReceived"] }, merged_into_id: null } });
  const bills = await tx.invoice.count({ where: { ...notPaid(), order: { ...mine, status: { not: "Completed" } } } });
  return { orders, bills };
}

/**
 * PUT /api/clients/:id/archived {archived} — a CSM archives or restores their own client (owner,
 * 2026-12-25). It takes effect at once and the admins are told. Refused while anything is open on it.
 */
export const setClientArchived = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const archived = (req.body as { archived?: unknown } | null)?.archived;
    if (!Number.isInteger(id) || typeof archived !== "boolean") return res.status(400).json({ message: "Pick a client." });
    const user = req.user!;
    const result = await prisma.$transaction(async (tx) => {
      // An order being saved for this client holds a key lock on its row, so this waits for that
      // order and then counts it. An order that comes later waits here, then makes it active again.
      await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${id} FOR UPDATE`;
      const client = await tx.client.findFirst({ where: { id, ...ownedBy(user.id) }, select: { name: true, is_active: true } });
      if (!client) return { status: 404, message: "That is not one of your clients." };
      if (client.is_active !== archived) return { status: 200 };
      if (archived) {
        const { orders, bills } = await openWorkOf(tx, client.name);
        const open = [orders && `${orders} open ${orders === 1 ? "order" : "orders"}`, bills && `${bills} unpaid ${bills === 1 ? "bill" : "bills"}`].filter(Boolean);
        if (open.length) return { status: 409, message: `${client.name} still has ${open.join(" and ")}. Close them first.` };
      }
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await tx.client.update({ where: { id }, data: { is_active: !archived } });
      await tx.auditLog.create({
        data: {
          table_name: "Client",
          record_id: id,
          action: archived ? "ARCHIVE" : "RESTORE",
          changed_by: user.id,
          user_name: user.username,
          old_data: { name: client.name, is_active: client.is_active },
          new_data: { name: client.name, is_active: !archived },
        },
      });
      return { status: 200, changed: client.name };
    }, { timeout: 60_000, maxWait: 10_000 });
    if (result.message) return res.status(result.status).json({ message: result.message });
    if (result.changed) {
      await refreshDrafts();
      await notifyRole("ADMIN", `Client ${archived ? "archived" : "restored"}: ${result.changed}`, `${user.name} ${archived ? "archived this client. An order for it makes it active again." : "restored this client."}`, "info").catch(() => {});
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Error archiving a client:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/clients/owners?name= — the client's CSM and backup CSM, or nulls for an open client; and a cash customer's area, which fills in its first store. */
export const clientOwners = async (req: Request, res: Response) => {
  try {
    const name = String(req.query.name || "").trim().slice(0, 200);
    if (!name) return res.status(400).json({ message: "Pick a client." });
    const owners = await ownersOf(prisma, name);
    if (!owners) return res.status(404).json({ message: "That client is not in the Master Library." });
    const cash = await prisma.client.findFirst({ where: { is_cash: true, name: { equals: owners.name, mode: "insensitive" } }, select: { address: true } });
    return res.status(200).json({ ...owners, cash_area: cash?.address ?? null });
  } catch (error) {
    console.error("Error reading client owners:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/clients/short-names — every client's full name and short name, archived ones too,
 * so old orders still show their short name. Every list shows the short name (owner,
 * 2026-12-22); bills and quotation documents keep the full name. Names only: no contacts, GSTIN or CSM.
 * `line_po` lists the clients whose orders take a PO on each line item.
 */
export const clientShortNames = async (_req: Request, res: Response) => {
  try {
    return res.status(200).json({ names: await shortNameMap(), line_po: await linePoClients() });
  } catch (error) {
    console.error("Error reading client short names:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
