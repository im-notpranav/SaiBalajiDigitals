/**
 * Cash customers nobody orders for (owner, 2026-12-28): after three months with no activity the
 * client is archived by itself. A new order makes it active again (utils/client-orders.ts), and its
 * CSM still finds it in the list. Never while an order is open or a bill unpaid.
 */
import { clientCsms } from "../utils/client-owner";
import { openWorkOf } from "../controllers/clients.controller";
import { SHARED_CASH_NAME } from "../utils/cash-customer";
import { prisma } from "../utils/prisma";
import { notifyRole, notifyUser } from "./notifications.service";
import { refreshDrafts } from "./upload-drafts";

export const IDLE_MONTHS = 3;

const monthsBefore = (now: Date, months: number) => {
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  // 31 May less three months is the last day of February.
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
};

/** Archives each cash customer idle since `IDLE_MONTHS` ago. Returns their names. */
export async function archiveIdleCashCustomers(now = new Date()): Promise<string[]> {
  const cutoff = monthsBefore(now, IDLE_MONTHS);
  // A client edited or restored since then counts as in use.
  const idle = {
    is_cash: true, is_active: true, created_at: { lt: cutoff }, updated_at: { lt: cutoff },
    // The shared client is always in use.
    NOT: { name: { equals: SHARED_CASH_NAME, mode: "insensitive" as const } },
  };
  const candidates = await prisma.client.findMany({ where: idle, select: { id: true } });
  const done: { name: string; csm: number | null }[] = [];
  for (const { id } of candidates) {
    const archived = await prisma.$transaction(async (tx) => {
      // As when a CSM archives by hand: an order being saved for this client is waited for, then counted.
      await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${id} FOR UPDATE`;
      const client = await tx.client.findFirst({ where: { id, ...idle }, select: { name: true, ...clientCsms } });
      if (!client) return null;
      const recent = await tx.order.count({
        where: {
          OR: [{ client_id: id }, { client_name: { equals: client.name, mode: "insensitive" } }],
          AND: [{ OR: [{ created_at: { gte: cutoff } }, { updated_at: { gte: cutoff } }] }],
        },
      });
      if (recent) return null;
      const open = await openWorkOf(tx, client.name);
      if (open.orders || open.bills) return null;
      await tx.client.update({ where: { id }, data: { is_active: false } });
      await tx.auditLog.create({
        data: {
          table_name: "Client",
          record_id: id,
          action: "ARCHIVE",
          changed_by: null,
          user_name: "System",
          old_data: { name: client.name, is_active: true },
          new_data: { name: client.name, is_active: false, via: `cash customer idle for ${IDLE_MONTHS} months` },
        },
      });
      return client;
    });
    if (archived) done.push({ name: archived.name, csm: archived.branchCsms.find((r) => r.csm_user_id)?.csm_user_id ?? null });
  }
  if (!done.length) return [];

  await refreshDrafts();
  const tell = (names: string[]) =>
    [
      names.length === 1 ? `Cash customer archived: ${names[0]}` : `${names.length} cash customers archived`,
      `No order for ${IDLE_MONTHS} months: ${names.slice(0, 12).join("; ")}${names.length > 12 ? `; and ${names.length - 12} more` : ""}. A new order makes a customer active again.`,
    ] as const;
  await notifyRole("ADMIN", ...tell(done.map((d) => d.name)), "info").catch(() => {});
  for (const csm of new Set(done.flatMap((d) => d.csm ?? [])))
    await notifyUser(csm, ...tell(done.filter((d) => d.csm === csm).map((d) => d.name)), "info").catch(() => {});
  return done.map((d) => d.name);
}

let timer: NodeJS.Timeout | null = null;

/** Checks every six hours; a client already archived is left alone. */
export function startCashArchive() {
  if (timer) return;
  const tick = () => {
    archiveIdleCashCustomers().catch((err) => console.error("Archiving idle cash customers failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 6 * 3_600_000);
  timer.unref();
  setTimeout(tick, 90_000).unref();
}
