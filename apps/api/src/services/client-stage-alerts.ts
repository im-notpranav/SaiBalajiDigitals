/**
 * Tells a client's logins as their order moves (owner, 2026-12-30): printing has started, our team
 * is on the way, a store is installed. Read from the records every two minutes rather than from
 * each place that changes them, so no way of starting or installing work is missed. Each piece of
 * news goes once (ClientStageAlert), stores installed together make one alert, and printing and
 * installation wait for the day: 8:00 to 21:00, India time.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { NOT_CANCELLED } from "../utils/order-status";
import { STORE_LINE } from "../utils/redo";
import { dayKey } from "../utils/work-allocation";
import { tellOrderClient } from "./client-order";

const HOUR = 3_600_000;
/** Older than this is not news, such as an order of a client who gets their login today. */
const FRESH_MS = 48 * HOUR;
const JOB_FRESH_MS = 6 * HOUR;

const orderPick = { id: true, order_no: true, client_id: true } as const;

/** True when this call is the first to tell it, so two servers never both do. */
const claim = async (order_id: number, key: string) => (await prisma.clientStageAlert.createMany({ data: [{ order_id, key }], skipDuplicates: true })).count > 0;

const names = (stores: { store_name: string }[]) => (stores.length > 3 ? `${stores.slice(0, 3).map((s) => s.store_name).join(", ")} and ${stores.length - 3} more` : stores.map((s) => s.store_name).join(", "));

export async function sendClientStageAlerts(now = new Date()): Promise<number> {
  const hour = new Date(+now + 5.5 * HOUR).getUTCHours();
  const daytime = hour >= 8 && hour < 21;
  const order: Prisma.OrderWhereInput = {
    merged_into_id: null, ...NOT_CANCELLED, is_general: false, is_lump_sum: false,
    linkedClient: { logins: { some: { role: "CLIENT", is_active: true, deleted_at: null } } },
  };
  const fresh = { gte: new Date(+now - FRESH_MS), lte: now };
  let sent = 0;

  const jobs = await prisma.workJob.findMany({
    where: { status: "STARTED", started_at: { gte: new Date(+now - JOB_FRESH_MS), lte: now }, order },
    select: { id: true, start_date: true, order: { select: orderPick }, stores: { select: { orderStore: { select: { store_name: true } } } } },
  });
  for (const j of jobs) {
    if (!(await claim(j.order!.id, `job:${j.id}:${dayKey(j.start_date)}`))) continue;
    const at = names(j.stores.map((s) => s.orderStore));
    await tellOrderClient(j.order!, `Our team is on the way: ${j.order!.order_no}`, at ? `The work is for ${at}.` : "The work on your order starts now.");
    sent++;
  }
  if (!daytime) return sent;

  const printing = await prisma.order.findMany({
    where: { AND: [order, { status: "Active", stageAlerts: { none: { key: "printing" } }, items: { some: { AND: [STORE_LINE, { started_at: fresh }] } } }] },
    select: orderPick,
  });
  for (const o of printing) {
    if (!(await claim(o.id, "printing"))) continue;
    await tellOrderClient(o, `Printing has started: ${o.order_no}`, "We will tell you when our team is on the way.");
    sent++;
  }

  const installed = await prisma.order.findMany({
    where: { AND: [order, { stores: { some: { installed_at: fresh } } }] },
    select: { ...orderPick, stores: { orderBy: { s_no: "asc" }, select: { id: true, store_name: true, installed_at: true } }, stageAlerts: { select: { key: true } } },
  });
  for (const o of installed) {
    const told = new Set(o.stageAlerts.map((a) => a.key));
    const news: typeof o.stores = [];
    for (const s of o.stores) {
      if (!s.installed_at || s.installed_at < fresh.gte || s.installed_at > now || told.has(`store:${s.id}`)) continue;
      if (await claim(o.id, `store:${s.id}`)) news.push(s);
    }
    if (!news.length) continue;
    const up = o.stores.filter((s) => s.installed_at).length;
    const all = up === o.stores.length;
    await tellOrderClient(
      o,
      all ? `Work completed: ${o.order_no}` : `Installed: ${o.order_no}`,
      `${names(news)} ${news.length === 1 ? "is" : "are"} installed. ${all ? "Please open the order and rate our work." : `${up} of ${o.stores.length} stores are done.`}`,
      "success",
    );
    sent++;
  }
  return sent;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

export function startClientStageAlerts() {
  if (timer) return;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await sendClientStageAlerts();
    } catch (err) {
      console.error("Client stage alerts failed:", (err as Error)?.message ?? err);
    } finally {
      busy = false;
    }
  };
  timer = setInterval(() => void tick(), 2 * 60_000);
  timer.unref();
  setTimeout(() => void tick(), 45_000).unref();
}
