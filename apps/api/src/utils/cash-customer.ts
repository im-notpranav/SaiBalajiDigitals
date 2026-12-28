import type { Prisma } from "@prisma/client";
import { nameKey } from "./master-names";
import { billingFigures, EPSILON } from "./order-billing";
import { ratesWaiting } from "./order-totals";
import { prisma } from "./prisma";

/**
 * Cash customers (owner, 2026-12-28). A cash customer carries only a company name, an area (kept in
 * `address`) and a phone. Its orders wait in Payments from the day they are made: money taken before
 * the installation is an advance, which the cash bill picks up when it is raised (utils/cash-bill.ts).
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** An order's client name can hold this many letters. */
const MAX_CLIENT_NAME = 100;

/** The one client every walk-in used to share. Its old orders stay; new ones need a real customer. */
export const SHARED_CASH_NAMES = ["cash customer", "cash customers"];
export const sharedCashProblem = (clientName: string): string | null =>
  SHARED_CASH_NAMES.includes(clientName.trim().toLowerCase())
    ? `"${clientName.trim()}" is not used for new orders. Pick the customer by name, or request a new cash customer with the company name, area and phone.`
    : null;

/** Office staff who see a cash customer's phone on the order. Never field staff, operators or designers. */
const CONTACT_ROLES = new Set(["ADMIN", "CSM", "ACCOUNTS", "OPERATIONS_HEAD", "OPERATION_MANAGER", "COST_CONTROL_MANAGER"]);
export const seesCashContact = (role: string | undefined) => !!role && CONTACT_ROLES.has(role);

export interface CashContact {
  phone: string | null;
  area: string | null;
}

/** Each cash customer's phone and area, by lower-case client name. */
export async function cashContacts(db: Db = prisma): Promise<Map<string, CashContact>> {
  const rows = await db.client.findMany({ where: { is_cash: true }, select: { name: true, contact_number: true, address: true } });
  return new Map(rows.map((c) => [c.name.toLowerCase(), { phone: c.contact_number, area: c.address }]));
}

/** The phone and area to show on this client's orders; null when it is not a cash customer. */
export async function cashContactOf(clientName: string): Promise<CashContact | null> {
  const c = await prisma.client.findFirst({
    where: { is_cash: true, name: { equals: clientName, mode: "insensitive" } },
    select: { contact_number: true, address: true },
  });
  return c && { phone: c.contact_number, area: c.address };
}

/** The last ten digits, so "+91 98480 12345" and "9848012345" are one phone. */
export const phoneKey = (raw: unknown) => String(raw ?? "").replace(/\D/g, "").slice(-10);

/**
 * The name to save a new cash customer under. The same company name with the same phone is the same
 * customer, so its name comes back as it is listed. With another phone it is a different customer and
 * takes the area: "Ravi Traders - Kukatpally". `problem` when that is taken too, or is too long.
 */
export function cashClientName(
  listed: { name: string; contact_number?: string | null }[],
  name: string,
  area: string,
  phone: string,
): { name: string; problem?: string } {
  const called = (n: string) => listed.filter((e) => nameKey(e.name) === nameKey(n));
  const samePhone = (rows: typeof listed) => rows.find((e) => phoneKey(e.contact_number) !== "" && phoneKey(e.contact_number) === phoneKey(phone));
  const first = called(name);
  if (!first.length) return { name };
  const same = samePhone(first);
  if (same) return { name: same.name };
  const full = `${name} - ${area.trim()}`;
  if (full.length > MAX_CLIENT_NAME) return { name, problem: `"${name}" is already in the list, and the name with its area is too long. Type a shorter name.` };
  const second = called(full);
  if (!second.length) return { name: full };
  const again = samePhone(second);
  if (again) return { name: again.name };
  return { name: full, problem: `"${full}" is already in the list with another phone number. Type a different name.` };
}

/** Cash orders with no bill yet, open and worth something: what Payments waits for before the bill. */
export async function unbilledCashOrders(db: Db = prisma) {
  const clients = await db.client.findMany({ where: { is_cash: true }, select: { id: true, name: true } });
  if (!clients.length) return [];
  const orders = await db.order.findMany({
    where: {
      merged_into_id: null,
      status: { notIn: ["Completed", "PaymentReceived"] },
      invoices: { none: {} },
      OR: [{ client_id: { in: clients.map((c) => c.id) } }, { client_name: { in: clients.map((c) => c.name) } }],
    },
    select: {
      id: true, order_no: true, client_name: true, created_by: true, creator_name: true, date: true,
      items: true,
      adjustments: { where: { status: "Approved" } },
      payments: { select: { amount: true, paid_on: true } },
    },
    orderBy: { id: "desc" },
  });
  return orders
    .map((o) => ({
      ...o,
      figures: billingFigures(o),
      /** A rate below the standard is not approved yet, so the amount may still change. */
      rate_waiting: ratesWaiting(o.items),
      last_paid_on: o.payments.reduce<Date | null>((m, p) => (!m || p.paid_on > m ? p.paid_on : m), null),
    }))
    .filter((o) => o.figures.value >= EPSILON);
}
