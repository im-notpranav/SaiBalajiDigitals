import type { Prisma } from "@prisma/client";
import { nameKey } from "./master-names";
import { billingFigures, EPSILON } from "./order-billing";
import { ratesWaiting } from "./order-totals";
import { prisma } from "./prisma";

/**
 * Cash customers and No Bill clients: their orders wait in Payments from the day they are made. Money
 * taken before the installation is an advance, which the bill the system raises then picks up
 * (utils/cash-bill.ts).
 *
 * Every CSM shares one client, "Cash Customer" (owner, 2026-12-29): the person's name, phone and area
 * are typed on the order and kept with it (OrderCashCustomer). Cash customers saved as clients of
 * their own before that keep their phone and area (`address`) on the client.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** An order's client name can hold this many letters. */
const MAX_CLIENT_NAME = 100;

/** The one client every walk-in shares. */
export const SHARED_CASH_NAME = "Cash Customer";
export const isSharedCash = (clientName: string) => clientName.trim().toLowerCase() === SHARED_CASH_NAME.toLowerCase();

export const CASH_DETAILS_MESSAGE = "Enter the customer / client name, phone and area.";

/** For ways of making an order that have no place to type who the customer is. */
export const sharedCashProblem = (clientName: string): string | null =>
  isSharedCash(clientName) ? `Open the order for "${SHARED_CASH_NAME}" from New Order, where the customer's name, phone and area are typed.` : null;

/** Clients whose orders the system bills by itself, so nobody asks for a bill: cash and No Bill. */
export const NOT_BILLED = { OR: [{ is_cash: true }, { no_bill: true }] } satisfies Prisma.ClientWhereInput;

/** Their names, in lower case. */
export async function notBilledNames(db: Db = prisma): Promise<Set<string>> {
  return new Set((await db.client.findMany({ where: NOT_BILLED, select: { name: true } })).map((c) => c.name.toLowerCase()));
}

/** Office staff who see a cash customer's phone on the order. Never field staff, operators or designers. */
const CONTACT_ROLES = new Set(["ADMIN", "CSM", "ACCOUNTS", "OPERATIONS_HEAD", "BRANCH_MANAGER", "OPERATION_MANAGER", "COST_CONTROL_MANAGER"]);
export const seesCashContact = (role: string | undefined) => !!role && CONTACT_ROLES.has(role);

export interface CashContact {
  /** Who the order is for, when its client is the shared one. */
  name: string | null;
  phone: string | null;
  area: string | null;
}

/** Who each of these orders is for, by order id. Orders of other clients are left out. */
export async function cashContactsFor(orders: { id: number; client_name: string }[], db: Db = prisma): Promise<Map<number, CashContact>> {
  const shared = orders.filter((o) => isSharedCash(o.client_name)).map((o) => o.id);
  const [saved, typed] = await Promise.all([
    db.client.findMany({ where: { is_cash: true }, select: { name: true, contact_number: true, address: true } }),
    shared.length ? db.orderCashCustomer.findMany({ where: { order_id: { in: shared } } }) : [],
  ]);
  const byName = new Map(saved.map((c) => [c.name.toLowerCase(), { name: null, phone: c.contact_number, area: c.address }]));
  const byOrder = new Map(typed.map((t) => [t.order_id, { name: t.name, phone: t.phone, area: t.area }]));
  const out = new Map<number, CashContact>();
  for (const o of orders) {
    const contact = byOrder.get(o.id) ?? byName.get(o.client_name.toLowerCase());
    if (contact) out.set(o.id, contact);
  }
  return out;
}

export const cashContactOf = async (order: { id: number; client_name: string }): Promise<CashContact | null> =>
  (await cashContactsFor([order])).get(order.id) ?? null;

/**
 * Reports name a cash customer by the person (owner, 2026-12-31): the client is the name typed on the
 * order, the store reads "Cash Customer" and the location is their mobile number. Changes the rows in
 * place, straight after they are read; filters by client have been applied by then. `places` gives the
 * stores of a row. Without `phone`, for people who may not see it, the location stays the area.
 */
export async function nameCashCustomers<T>(
  rows: T[],
  orderOf: (row: T) => { id: number; client_name: string } | null | undefined,
  places: (row: T) => ({ store_name: string; location?: string } | null | undefined)[] = () => [],
  phone = true,
): Promise<Map<number, CashContact>> {
  const orders = new Map<number, { id: number; client_name: string }>();
  for (const row of rows) {
    const o = orderOf(row);
    if (o) orders.set(o.id, { id: o.id, client_name: o.client_name });
  }
  const contacts = orders.size ? await cashContactsFor([...orders.values()]) : new Map<number, CashContact>();
  if (!contacts.size) return contacts;
  for (const row of rows) {
    const o = orderOf(row);
    const who = o && contacts.get(o.id);
    if (!who) continue;
    if (who.name) o.client_name = who.name;
    for (const s of places(row)) {
      if (!s) continue;
      s.store_name = SHARED_CASH_NAME;
      if (phone && s.location !== undefined) s.location = who.phone ?? "";
    }
  }
  return contacts;
}

/** "Cash Customer (Ravi)" where the order says who, else the client's name. */
export const cashLabel = (clientName: string, person: { name: string | null } | null | undefined) =>
  person?.name ? `${clientName} (${person.name})` : clientName;

/** For a change log that more people read than may see the phone. */
export const maskedCustomer = (c: { name: string; phone: string; area: string } | null | undefined) =>
  c ? `${c.name}, ${c.area}, phone ending ${c.phone.slice(-4)}` : "";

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

/** Cash and No Bill orders with no bill yet, open and worth something: what Payments waits for before the bill. */
export async function unbilledCashOrders(db: Db = prisma) {
  const clients = await db.client.findMany({ where: NOT_BILLED, select: { id: true, name: true, is_cash: true } });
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
  const cash = new Set(clients.filter((c) => c.is_cash).map((c) => c.name.toLowerCase()));
  return orders
    .map((o) => ({
      ...o,
      /** A No Bill client's, not a cash customer's. */
      no_bill: !cash.has(o.client_name.toLowerCase()),
      figures: billingFigures(o),
      /** A rate below the standard is not approved yet, so the amount may still change. */
      rate_waiting: ratesWaiting(o.items),
      last_paid_on: o.payments.reduce<Date | null>((m, p) => (!m || p.paid_on > m ? p.paid_on : m), null),
    }))
    .filter((o) => o.figures.value >= EPSILON);
}
