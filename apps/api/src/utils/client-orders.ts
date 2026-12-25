import type { Prisma } from "@prisma/client";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { nameKey } from "./lookups";
import { prisma } from "./prisma";

/**
 * What a new order does to its client (owner, 2026-12-25): an archived client becomes active
 * again, and the client's own logins are told about the order.
 */

/** Puts an archived client back in use. Call inside the transaction that gives it an order. True when it was archived. */
export async function reactivateClient(
  tx: Prisma.TransactionClient,
  clientName: string,
  orderNo: string,
  by: { id: number; username?: string | null },
): Promise<boolean> {
  const archived = await tx.client.findMany({
    where: { is_active: false, name: { equals: clientName.trim(), mode: "insensitive" } },
    select: { id: true, name: true },
  });
  const rows = archived.filter((x) => nameKey(x.name) === nameKey(clientName));
  for (const c of rows) {
    await tx.client.update({ where: { id: c.id }, data: { is_active: true } });
    await tx.auditLog.create({
      data: {
        table_name: "Client",
        record_id: c.id,
        action: "RESTORE",
        changed_by: by.id,
        user_name: by.username ?? null,
        old_data: { name: c.name, is_active: false },
        new_data: { name: c.name, is_active: true, via: `order ${orderNo}` },
      },
    });
  }
  return rows.length > 0;
}

/** Tells the client's logins that an order was opened for them. Never fails the order. */
export async function tellClientOfOrder(orderId: number): Promise<void> {
  try {
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, order_no: true, client_id: true } });
    if (!order?.client_id) return;
    const logins = await prisma.user.findMany({
      where: { role: "CLIENT", client_id: order.client_id, is_active: true, deleted_at: null },
      select: { id: true },
    });
    await Promise.all(
      logins.map((u) =>
        notifyUser(u.id, `New order ${order.order_no}`, "Sai Balaji Digitals has opened this order for you. Follow its progress here.", "success", order.id, `order/${order.id}`),
      ),
    );
  } catch (err) {
    console.error("tellClientOfOrder", err);
  }
}

/** Tells the admins that an order brought an archived client back. */
export const tellAdminsReactivated = (clientName: string, orderNo: string, byName: string) =>
  notifyRole("ADMIN", `Client active again: ${clientName}`, `${byName} opened ${orderNo} for this archived client.`, "info").catch(() => {});
