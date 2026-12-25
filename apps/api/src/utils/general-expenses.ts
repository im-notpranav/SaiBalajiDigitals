import { prisma } from "./prisma";
import { RESERVED_NUMBERS, deriveYY } from "./order-sequence";

/**
 * General expenses (owner, 2026-12-25): ORD{YY}0001 to 0020 are not client orders but office
 * expenses such as rent or electricity. Each is an Order row with is_general set, so a payment
 * request hangs on it like on any other order; its name is kept in client_name. Anyone who raises
 * requests may use them, no bill is asked for, and the Admin or the Production Manager approves.
 */

export const GENERAL_NAME = "General Expenses";
const orderNo = (yy: string, n: number) => `ORD${yy}${String(n).padStart(4, "0")}`;

/**
 * Adds this financial year's rows, each named as last year's was. A number a client's order already
 * holds is left with that order.
 */
export async function ensureGeneralOrders(): Promise<string> {
  const yy = deriveYY();
  if ((await prisma.order.count({ where: generalOrderWhere(yy) })) >= RESERVED_NUMBERS) return yy;
  const lastYear = String((Number(yy) + 99) % 100).padStart(2, "0");
  const before = await prisma.order.findMany({
    where: { is_general: true, order_no: { startsWith: `ORD${lastYear}` } },
    select: { order_no: true, client_name: true },
  });
  const names = new Map(before.map((o) => [o.order_no.slice(-4), o.client_name]));
  await prisma.order.createMany({
    data: Array.from({ length: RESERVED_NUMBERS }, (_, i) => {
      const order_no = orderNo(yy, i + 1);
      return { order_no, client_name: names.get(order_no.slice(-4)) ?? GENERAL_NAME, creator_name: "Office", is_general: true };
    }),
    skipDuplicates: true,
  });
  return yy;
}

/** The orders a request may be raised on as a general expense: this financial year's. */
export const generalOrderWhere = (yy: string) => ({ is_general: true, order_no: { startsWith: `ORD${yy}` } });

/**
 * What a search in the order picker finds. They show only when looked for (owner, 2026-12-25): by
 * the whole number (ORD260001, 260001 or 0001) or by name, never while someone types ORD26.
 */
export async function searchGeneralOrders(q: string) {
  const byNumber = /^(?:(?:ORD)?\d{2})?(00\d{2})$/i.exec(q);
  const byName = q.length >= 3 && !/^(ORD|\d)/i.test(q);
  if (!byNumber && !byName) return [];
  const yy = await ensureGeneralOrders();
  return prisma.order.findMany({
    where: {
      AND: [
        generalOrderWhere(yy),
        byNumber ? { order_no: { contains: q, mode: "insensitive" } } : { client_name: { contains: q, mode: "insensitive" } },
      ],
    },
    select: { id: true, order_no: true, client_name: true, status: true },
    orderBy: { order_no: "asc" },
  });
}
