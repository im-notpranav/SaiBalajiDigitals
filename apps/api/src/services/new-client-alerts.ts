/**
 * The admins hear of every new client and every new cash customer (owner, 2026-12-31). A cash customer
 * is new when no other order carries their mobile number. Never throws: the record is saved by then.
 */
import { maskedCustomer } from "../utils/cash-customer";
import { prisma } from "../utils/prisma";
import { notifyRole } from "./notifications.service";

const quiet = (what: string) => (err: unknown) => console.error(`[new client] ${what}:`, err);

export async function tellAdminsNewCashCustomer(orderId: number, by: string): Promise<void> {
  try {
    const who = await prisma.orderCashCustomer.findUnique({ where: { order_id: orderId }, include: { order: { select: { order_no: true } } } });
    if (!who) return;
    const before = await prisma.orderCashCustomer.count({ where: { phone: who.phone, order_id: { not: orderId } } });
    if (before) return;
    await notifyRole("ADMIN", `New cash customer: ${who.name}`, `${by} added this cash customer on order ${who.order.order_no}: ${maskedCustomer(who)}.`, "info", orderId, `client-orders/o${orderId}`);
  } catch (err) {
    quiet("cash customer")(err);
  }
}

export async function tellAdminsNewClient(client: { id: number; name: string; code?: string | null }, by: string): Promise<void> {
  await notifyRole("ADMIN", `New client: ${client.name}`, `${by} added this client${client.code ? ` as ${client.code}` : ""}.`, "info", null, `client-orders/c${client.id}`).catch(quiet("client"));
}

/** An upload tells of all its clients at once. */
export async function tellAdminsNewClients(names: string[], by: string): Promise<void> {
  if (!names.length) return;
  const shown = names.slice(0, 5).join(", ");
  const title = names.length === 1 ? `New client: ${names[0]}` : `${names.length} new clients`;
  await notifyRole("ADMIN", title, `${by} added ${shown}${names.length > 5 ? ` and ${names.length - 5} more` : ""} by upload.`, "info", null, "client-orders").catch(quiet("upload"));
}
