import type { Prisma, Role } from "@prisma/client";
import { normaliseUpi } from "./validators";

/**
 * Who a payment request is paid to (owner, 2026-12-23): the requester, or, when a CSM asks for
 * someone else, the paster, helper or driver on the order (`payee_id`) or a typed name
 * (`payee_name`). Their number fills itself in.
 */

type Db = Prisma.TransactionClient;
export interface PayTo {
  upi_method: "MOBILE";
  upi_id: string;
}

/**
 * The mobile number each person is paid on: the UPI number in their bank details (owner,
 * 2027-01-01), else the one on their profile, else the last one used.
 * A UPI ID is no longer filled in (owner, 2026-12-30); a saved QR is offered beside this.
 * People with neither are left out, and the form asks.
 */
export async function defaultPayTo(db: Db, userIds: number[]): Promise<Map<number, PayTo>> {
  const ids = [...new Set(userIds)];
  const out = new Map<number, PayTo>();
  if (!ids.length) return out;
  const people = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, phone: true, bank: { select: { upi_number: true } } } });
  for (const p of people) {
    if (p.bank?.upi_number) {
      out.set(p.id, { upi_method: "MOBILE", upi_id: p.bank.upi_number });
      continue;
    }
    const mobile = p.phone ? normaliseUpi("MOBILE", p.phone) : null;
    if (mobile?.ok) out.set(p.id, { upi_method: "MOBILE", upi_id: mobile.value });
  }
  const rest = ids.filter((id) => !out.has(id));
  if (rest.length) {
    const last = await db.paymentRequest.findMany({
      where: {
        upi_method: "MOBILE",
        upi_id: { not: null },
        OR: [{ payee_id: { in: rest } }, { requested_by: { in: rest }, payee_id: null, payee_name: null }],
      },
      select: { requested_by: true, payee_id: true, upi_id: true },
      orderBy: { id: "desc" },
      take: 500,
    });
    for (const r of last) {
      const who = r.payee_id ?? r.requested_by;
      if (!out.has(who)) out.set(who, { upi_method: "MOBILE", upi_id: r.upi_id! });
    }
  }
  return out;
}

export interface OrderPerson {
  id: number;
  name: string;
  slot_role: Role;
  work_job_id: number;
}

/** The pasters, helpers and drivers on an order's jobs, each once, the latest job first. */
export async function peopleOnOrders(db: Db, orderIds: number[]): Promise<Map<number, OrderPerson[]>> {
  const out = new Map<number, OrderPerson[]>();
  if (!orderIds.length) return out;
  const rows = await db.workJobMember.findMany({
    where: { job: { order_id: { in: orderIds }, status: { not: "CANCELLED" } }, user: { is_active: true, deleted_at: null } },
    select: { slot_role: true, job_id: true, job: { select: { order_id: true } }, user: { select: { id: true, name: true } } },
    orderBy: { job_id: "desc" },
  });
  for (const m of rows) {
    const list = out.get(m.job.order_id!) ?? [];
    if (!list.some((p) => p.id === m.user.id)) list.push({ id: m.user.id, name: m.user.name, slot_role: m.slot_role, work_job_id: m.job_id });
    out.set(m.job.order_id!, list);
  }
  return out;
}

const FIELD: Role[] = ["PASTER", "HELPER", "DRIVER"];
/** Every active paster, helper and driver: whom a CSM may pay when nobody was assigned in the app. */
export async function fieldPeople(db: Db, id?: number): Promise<{ id: number; name: string; slot_role: Role }[]> {
  const rows = await db.user.findMany({
    where: { ...(id ? { id } : {}), is_active: true, deleted_at: null, OR: [{ role: { in: FIELD } }, { extra_roles: { hasSome: FIELD } }] },
    select: { id: true, name: true, role: true, extra_roles: true },
    orderBy: { name: "asc" },
  });
  return rows.map((u) => ({ id: u.id, name: u.name, slot_role: [u.role, ...u.extra_roles].find((r) => FIELD.includes(r))! }));
}

/**
 * Whose bank details and QR this person keeps (owner, 2026-12-31): the Admin everyone's, Cost
 * Control everyone's but their own, and a CSM the QR of field staff.
 */
export const keepsPayDetailsOf = (actor: { id: number; role: string }): Prisma.UserWhereInput | null => {
  const employee = { deleted_at: null, role: { not: "CLIENT" as const } };
  if (actor.role === "ADMIN") return employee;
  if (actor.role === "COST_CONTROL_MANAGER") return { ...employee, id: { not: actor.id } };
  return actor.role === "CSM" ? { ...employee, is_active: true, OR: [{ role: { in: FIELD } }, { extra_roles: { hasSome: FIELD } }] } : null;
};

/**
 * The UPI number saved for the person paid, when the request is paid on another one (owner,
 * 2027-01-01). Nobody is compared for a payee given by name, a QR, or a person with none saved.
 */
export function otherSavedNumber(r: {
  upi_method: string;
  upi_id: string | null;
  payee_name: string | null;
  payee: { bank: { upi_number: string } | null } | null;
  requester: { bank: { upi_number: string } | null };
}): string | null {
  if (r.payee_name || r.upi_method !== "MOBILE" || !r.upi_id) return null;
  const saved = (r.payee ?? r.requester).bank?.upi_number;
  return saved && saved !== r.upi_id ? saved : null;
}

/** The requester and, when someone else is paid, that person: neither may approve or pay it. */
export const partiesOf = (r: { requested_by: number; payee_id?: number | null }): number[] =>
  r.payee_id && r.payee_id !== r.requested_by ? [r.requested_by, r.payee_id] : [r.requested_by];

type Named = { requester: { name: string }; payee?: { name: string } | null; payee_name?: string | null };
/** Who the money is for. */
export const payeeName = (r: Named): string => r.payee?.name ?? r.payee_name ?? r.requester.name;
/** "Ravi (asked by Anita)", or just "Anita" when it is for the one who asked. */
export const payeeAndAsker = (r: Named): string =>
  r.payee || r.payee_name ? `${payeeName(r)} (asked by ${r.requester.name})` : r.requester.name;
