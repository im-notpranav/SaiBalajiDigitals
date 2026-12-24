import type { Prisma } from "@prisma/client";
import { billingFigures, installedValue } from "./order-billing";

export class FinanceConflict extends Error {}

// All competing invoice, settlement, installation and approval writes serialise here.
export async function lockFinance(tx: Prisma.TransactionClient, id: number) {
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
}

export async function currentFinance(tx: Prisma.TransactionClient, id: number) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id },
    include: {
      items: true, invoices: true, stores: true,
      adjustments: { where: { status: "Approved" } },
    },
  });
  return order;
}

export function checkCoverage(order: Awaited<ReturnType<typeof currentFinance>>, actorId?: number) {
  const { value, billed } = billingFigures(order);
  const installed = installedValue(order);
  if (billed > value + 0.005 || billed > installed + Number(order.advance_limit) + 0.005)
    throw new FinanceConflict("The bills would exceed the order value or installed work plus approved advance.");
  if (actorId && billed > installed + 0.005 && actorId === order.advance_approved_by)
    throw new FinanceConflict("A different employee must issue the advance invoice.");
}

export async function checkReversal(tx: Prisma.TransactionClient, orderId: number, storeId: number, automatic = false, itemId: number | null = null) {
  await lockFinance(tx, orderId);
  const order = await currentFinance(tx, orderId);
  const store = order.stores.find(s => s.id === storeId);
  if (!store || store.invoice_id != null || order.status === "Completed" || (automatic && !store.installed_auto))
    throw new FinanceConflict("This installation cannot be reversed. Check the store and its bills.");
  store.installed_at = null;
  // One line taken back leaves the store's other installed lines counted.
  for (const i of order.items) if (i.order_store_id === storeId && (!itemId || i.id === itemId)) i.installed_at = null;
  checkCoverage(order);
}

export async function checkInvoiceUpdate(tx: Prisma.TransactionClient, orderId: number, invoiceId: number, updated: Date) {
  await lockFinance(tx, orderId);
  const invoice = await tx.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice || invoice.order_id !== orderId || invoice.updated_at.getTime() !== updated.getTime())
    throw new FinanceConflict("The invoice changed. Reload before continuing.");
  return invoice;
}
