import jwt from "jsonwebtoken";
import request from "supertest";
import type { Role } from "@prisma/client";
import app from "../../src/app";
import { prisma } from "../../src/utils/prisma";

export { prisma };

let seq = 0;
/** Unique per run and per call, so files sharing the test database never collide. */
export const uniq = (prefix: string) => `${prefix}${Date.now().toString(36)}${++seq}`;

/** The bill photo a "No need to submit details" request carries: a tiny JPEG, different each time. */
export const testBill = () => ({
  name: "bill.jpg",
  data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(uniq("bill-photo-"))]).toString("base64"),
});

export async function makeUser(role: Role, over: { is_super_admin?: boolean; is_active?: boolean } = {}) {
  // Usernames are stored in capitals (CHECK user_username_upper).
  const username = uniq(role.slice(0, 6)).toUpperCase();
  return prisma.user.create({ data: { name: username, username, password: "not-used", role, ...over } });
}

/**
 * Puts names in the Master Library, as the admin would, so orders may use them. A name that is
 * already there is left as it is.
 */
export async function addMasters(names: { clients?: string[]; media?: string[]; locations?: string[] }) {
  await prisma.client.createMany({ data: (names.clients ?? []).map((name) => ({ name })), skipDuplicates: true });
  await prisma.media.createMany({ data: (names.media ?? []).map((name) => ({ name })), skipDuplicates: true });
  await prisma.area.createMany({
    data: (names.locations ?? []).map((name) => ({ name, base_branch_id: 1 })),
    skipDuplicates: true,
  });
}

type Csms = { csm_user_id?: number | null; backup_csm_user_id?: number | null; backup_finance?: boolean; backup_conversion?: boolean };
const split = ({ csm_user_id, backup_csm_user_id, backup_finance, backup_conversion, ...rest }: any) => ({
  rest,
  csms: Object.fromEntries(Object.entries({ csm_user_id, backup_csm_user_id, backup_finance, backup_conversion }).filter(([, v]) => v !== undefined)) as Csms,
});
/** A client's columns with its CSM and backup in a branch (Hyderabad), ready for prisma.client.create. */
export const clientData = (d: Record<string, unknown>, branch_id = 1): any => {
  const { rest, csms } = split(d);
  return { ...rest, ...(csms.csm_user_id || csms.backup_csm_user_id ? { branchCsms: { create: { branch_id, ...csms } } } : {}) };
};
/** Sets who looks after a client in a branch (Hyderabad), and returns the client. */
export async function setCsm(where: { id: number } | { name: string }, d: Csms, branch_id = 1) {
  const client = await prisma.client.findUniqueOrThrow({ where });
  const key = { client_id: client.id, branch_id };
  await prisma.clientBranchCsm.upsert({ where: { client_id_branch_id: key }, create: { ...key, ...d }, update: d });
  return client;
}
/** Who looks after a client in a branch (Hyderabad). */
export const csmsIn = async (where: { id: number } | { name: string }, branch_id = 1) => {
  const r = await prisma.clientBranchCsm.findFirst({ where: { client: where, branch_id } });
  return { csm_user_id: r?.csm_user_id ?? null, backup_csm_user_id: r?.backup_csm_user_id ?? null };
};

type U = { id: number; username: string; name: string; role: Role | string };

/**
 * Requests signed in as `u`. The cookie is minted directly rather than through /login,
 * whose rate limit would trip across a test run; `authenticate` still re-reads the user.
 */
export function as(u: U) {
  const cookie = `token=${jwt.sign({ id: u.id, username: u.username, name: u.name, role: u.role }, process.env.JWT_SECRET!)}`;
  const agent = request(app);
  return {
    get: (url: string) => agent.get(url).set("Cookie", cookie),
    post: (url: string) => agent.post(url).set("Cookie", cookie),
    put: (url: string) => agent.put(url).set("Cookie", cookie),
    patch: (url: string) => agent.patch(url).set("Cookie", cookie),
    delete: (url: string) => agent.delete(url).set("Cookie", cookie),
  };
}

/**
 * An order raised by `csm` with one store holding one ₹1,000 item. `produced` gives the item to
 * an operator and marks it printed, so a field team may be booked on it (owner, 2026-12-12).
 */
export async function makeOrder(csm: U, opts: { installed?: boolean; produced?: boolean } = {}) {
  const order = await prisma.order.create({
    data: {
      order_no: uniq("T"),
      client_name: "Test client",
      creator_name: csm.name,
      created_by: csm.id,
      // Installed everywhere and nothing billed is the "Installed" stage (2026-12-20).
      status: opts.installed ? "Installed" : "Active",
      stores: { create: [{ s_no: 1, store_name: uniq("Store "), location: "Hyderabad", installed_at: opts.installed ? new Date() : null }] },
    },
    include: { stores: true },
  });
  const store = order.stores[0];
  await prisma.orderItem.create({
    data: {
      order_id: order.id,
      order_store_id: store.id,
      s_no: 1,
      media: "Flex",
      width_inches: 120,
      height_inches: 120,
      qty: 1,
      total_sft: 100,
      rate: 10,
      amount: 1000,
      production_completed: !!opts.produced,
      installed_at: opts.installed ? new Date() : null,
      ...(opts.produced ? { assignments: { create: { user_id: csm.id, completed: true } } } : {}),
    },
  });
  return { order, store };
}

/** The replacement line a reprint is asked with (2026-12-31): the saved line's own details, with any changes. */
export async function reprintOf(itemId: number, changes: Record<string, unknown> = {}) {
  const i = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } });
  return { media: i.media, width_inches: Number(i.width_inches), height_inches: Number(i.height_inches), qty: Number(i.qty), rate: Number(i.rate), ...changes };
}

/** Only `keep` stays an active Cost Control Manager. */
/** The one client every CSM's cash orders share. The migration makes it; the test database starts without its rows. */
export const sharedCash = () =>
  prisma.client.upsert({ where: { name: "Cash Customer" }, create: { name: "Cash Customer", is_cash: true, is_house: true }, update: { is_cash: true, is_house: true, is_active: true, code: null } });

export const onlyActiveCcm = (keep: { id: number } | null) =>
  prisma.user.updateMany({
    where: { role: "COST_CONTROL_MANAGER", ...(keep ? { id: { not: keep.id } } : {}) },
    data: { is_active: false },
  });

/** The details a new client must carry since 2026-12-14 (name and code aside). */
export const CLIENT_DETAILS = {
  short_name: "TC",
  address: "1-2-3, Ameerpet, Hyderabad 500016",
  state: "Telangana",
  gstin: "36ABCDE1234F1Z5",
  contact_person: "Test Contact",
  contact_number: "9000000001",
  email: "contact@example.com",
};

/** A bank in use, with made-up details, to approve payments from. */
export const makeBank = () =>
  prisma.bankAccount.create({ data: { short_name: uniq("Bank "), account_name: "Test Account", account_number: "000000000001", bank_name: "Test Bank", ifsc: "TEST0000001", status: "ACTIVE" } });
