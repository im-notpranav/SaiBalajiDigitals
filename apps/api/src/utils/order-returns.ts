import type { Prisma } from "@prisma/client";
import type { prisma } from "./prisma";

/**
 * What was sent back on an order (services/approval-returns) and is not corrected yet. Kept apart from
 * that service, as the order's own status and its cancelling ask here.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * True while a request waits on the order, or one was sent back whose correction a closed order would
 * refuse. Read in one statement: a corrected request and the end of its send back are saved together,
 * and two reads could fall on either side of that. Someone who has left corrects nothing.
 */
export async function requestsToCome(db: Db, orderId: number): Promise<boolean> {
  const [row] = await db.$queryRaw<{ waiting: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM "ChangeRequest" WHERE order_id = ${orderId} AND status = 'PENDING')
        OR EXISTS (SELECT 1 FROM "OrderAdjustment" WHERE order_id = ${orderId} AND status = 'Requested')
        OR EXISTS (
          SELECT 1 FROM "ApprovalReturn" b JOIN "User" u ON u.id = b.user_id AND u.is_active
           WHERE b.resolved_at IS NULL AND (
                (b.source = 'change' AND b.ref_id IN (SELECT id FROM "ChangeRequest" WHERE order_id = ${orderId}))
             OR (b.source = 'adjustment' AND b.ref_id IN (SELECT id FROM "OrderAdjustment" WHERE order_id = ${orderId}))
             OR (b.source IN ('line_remark', 'low_rate') AND b.ref_id IN (SELECT id FROM "OrderItem" WHERE order_id = ${orderId})))
        ) AS waiting`;
  return !!row?.waiting;
}

/**
 * Ends every open send back on a cancelled order: nothing more is asked for on it. A reprint's own line
 * went when it was sent back, so that one is known by the order's change log.
 */
export async function endReturns(tx: Prisma.TransactionClient, orderId: number): Promise<void> {
  await tx.$executeRaw`
    UPDATE "ApprovalReturn" SET resolved_at = ${new Date()}
     WHERE resolved_at IS NULL AND (
          (source = 'change' AND ref_id IN (SELECT id FROM "ChangeRequest" WHERE order_id = ${orderId}))
       OR (source = 'adjustment' AND ref_id IN (SELECT id FROM "OrderAdjustment" WHERE order_id = ${orderId}))
       OR (source = 'close_short' AND ref_id IN (SELECT id FROM "CloseRequest" WHERE order_id = ${orderId}))
       OR (source = 'payment_claim' AND ref_id IN (SELECT id FROM "ClientPaymentClaim" WHERE order_id = ${orderId}))
       OR (source = 'credit_note' AND ref_id IN (SELECT n.id FROM "CreditNote" n JOIN "Invoice" i ON i.id = n.invoice_id WHERE i.order_id = ${orderId}))
       OR (source IN ('line_remark', 'low_rate') AND ref_id IN (SELECT id FROM "OrderItem" WHERE order_id = ${orderId}))
       OR (source = 'line_remark' AND ref_id IN (SELECT order_item_id FROM "OrderChangeLog" WHERE order_id = ${orderId})))`;
}

/** The order a send back hangs on, when its closing waits for the correction (requestsToCome). */
export async function returnOrder(db: Db, r: { source: string; ref_id: number }): Promise<number | null> {
  const pick = { where: { id: r.ref_id }, select: { order_id: true } };
  const row =
    r.source === "change" ? await db.changeRequest.findUnique(pick)
    : r.source === "adjustment" ? await db.orderAdjustment.findUnique(pick)
    : r.source === "line_remark" || r.source === "low_rate" ? await db.orderItem.findUnique(pick)
    : null;
  return row?.order_id ?? null;
}

/** Minutes each side of a send back in which its own change to the line was written. */
const NEAR = 5;

/**
 * A line as it was when its remark was sent back: the remark was taken off, or the reprint's line taken
 * away, so it is only in the change history. That table is indexed by its number alone, and the numbers
 * follow the time, so the rows written around the send back are found by halving, however old it is.
 */
export async function lineAsAsked(db: Db, itemId: number, returnedAt: Date): Promise<Record<string, any> | null> {
  const from = new Date(returnedAt.getTime() - NEAR * 60_000);
  const to = new Date(returnedAt.getTime() + NEAR * 60_000);
  const firstAt = async (at: Date): Promise<bigint | null> => {
    const [row] = await db.$queryRaw<{ id: bigint }[]>`
      WITH RECURSIVE s(lo, hi) AS (
        SELECT min(id), max(id) + 1 FROM "AuditLog"
        UNION ALL
        SELECT CASE WHEN m.changed_at < ${at} THEN m.id + 1 ELSE s.lo END, CASE WHEN m.changed_at < ${at} THEN s.hi ELSE (s.lo + s.hi) / 2 END
          FROM s, LATERAL (SELECT id, changed_at FROM "AuditLog" WHERE id >= (s.lo + s.hi) / 2 ORDER BY id LIMIT 1) m
         WHERE s.lo < s.hi
      ) SELECT lo AS id FROM s WHERE lo >= hi LIMIT 1`;
    return row?.id ?? null;
  };
  const [lo, hi] = [await firstAt(from), await firstAt(to)];
  if (lo == null || hi == null) return null;
  const [row] = await db.$queryRaw<{ old_data: Record<string, any> }[]>`
    SELECT old_data FROM "AuditLog"
     WHERE id >= ${lo} AND id < ${hi} AND table_name = 'OrderItem' AND record_id = ${itemId}
       AND (action = 'DELETE' OR (action = 'UPDATE' AND old_data->>'remarks' IS NOT NULL AND new_data->>'remarks' IS NULL AND old_data->>'remarks_confirmed' = 'false'))
     ORDER BY abs(extract(epoch FROM changed_at - ${returnedAt})), id DESC LIMIT 1`;
  return row?.old_data ?? null;
}
