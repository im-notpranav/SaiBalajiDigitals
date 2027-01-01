import { clientCsms, csmShown } from "../utils/client-owner";
import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { safely } from "../middlewares/errors";
import { dbId } from "../utils/db-id";
import { notifyUser, sentence } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { activeRelease, blockStateFor, EXCEPTION_DAYS } from "../utils/order-blocks";

/**
 * Order-number blocks: what blocks a client for the signed-in user, the CSM's request for an
 * exception, the admin's decision, and the per-client settings.
 */

const DAY_MS = 24 * 3600_000;

/** GET /api/order-blocks/check?client=… */
export const checkBlock = async (req: Request, res: Response) => {
  const client = String(req.query.client ?? "").trim();
  if (!client) return res.status(400).json({ message: "Pick a client." });
  try {
    return res.json(await blockStateFor(req.user!, client));
  } catch (err) {
    console.error("checkBlock", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const requestSchema = z.object({
  client_name: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(5, "Say why this order cannot wait.").max(1000),
});

/** POST /api/order-blocks/exceptions — a CSM asks the admin to allow one order. */
export const requestException = async (req: Request, res: Response) => {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const user = req.user!;
  try {
    const client = await prisma.client.findFirst({ where: { name: { equals: parsed.data.client_name, mode: "insensitive" } }, select: { name: true } });
    if (!client) return res.status(400).json({ message: "That client is not in the Master Library." });
    const state = await blockStateFor(user, client.name);
    if (!state.blocked) return res.status(400).json({ message: `${client.name} is not on hold. You can open the order.` });
    if (state.exception) return res.status(409).json({ message: "You already have an approved exception for this client. Open the order." });
    if (state.pending_request) return res.status(409).json({ message: "Your request for this client is already with the admin." });
    const created = await prisma.$transaction(async (tx) => {
      const made = await tx.orderBlockException.create({
        data: { client_name: client.name, reason: parsed.data.reason, requested_by: user.id },
      });
      await resolveReturn(tx, req, "order_block", made.id);
      return made;
    });
    await notifyApprovers({
      kinds: ["CLIENT_HOLD"],
      parties: [user.id],
      title: `Order exception asked for ${client.name}`,
      body: `${user.name} needs a new order for ${client.name}, which is on hold. Reason: ${parsed.data.reason}`,
      adminLink: `holds/${created.id}`,
      item: `order_block/${created.id}`,
    }).catch(() => {});
    return res.status(201).json({ exception: created });
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("requestException", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/order-blocks/exceptions?status=… — the admin sees all; others their own. */
export const listExceptions = async (req: Request, res: Response) => {
  const user = req.user!;
  const status = String(req.query.status ?? "");
  try {
    const rows = await prisma.orderBlockException.findMany({
      where: {
        ...(user.role === "ADMIN" ? {} : { requested_by: user.id }),
        ...(status === "PENDING" || status === "APPROVED" || status === "REJECTED" ? { status } : {}),
      },
      orderBy: [{ created_at: "desc" }],
      take: 300,
    });
    const ids = [...new Set(rows.flatMap((r) => [r.requested_by, r.decided_by]).filter((x): x is number => !!x))];
    const orderIds = rows.map((r) => r.used_order_id).filter((x): x is number => !!x);
    const [people, orders] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, username: true } }),
      prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, order_no: true } }),
    ]);
    const who = new Map(people.map((p) => [p.id, p]));
    const orderNo = new Map(orders.map((o) => [o.id, o.order_no]));
    const now = Date.now();
    const exceptions = await Promise.all(
      rows.map(async (r) => ({
        ...r,
        requester: r.requested_by ? who.get(r.requested_by) ?? null : null,
        decider: r.decided_by ? who.get(r.decided_by) ?? null : null,
        used_order_no: r.used_order_id ? orderNo.get(r.used_order_id) ?? null : null,
        expired: r.status === "APPROVED" && !r.used_at && !!r.decided_at && now - r.decided_at.getTime() > EXCEPTION_DAYS * DAY_MS,
        // The admin sees why the client is on hold while deciding.
        reasons:
          r.status === "PENDING" && user.role === "ADMIN"
            ? (await blockStateFor({ id: r.requested_by ?? 0, role: "CSM" }, r.client_name)).reasons
            : undefined,
      })),
    );
    return res.json({ exceptions: await markReturned("order_block", exceptions) });
  } catch (err) {
    console.error("listExceptions", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/order-blocks/exceptions/count — the sidebar badge. */
export const exceptionCount = safely(async (_req, res) => {
  const pending = await prisma.orderBlockException.count({ where: { status: "PENDING" } });
  return res.json({ pending });
});

const decideSchema = z.object({ note: z.string().trim().max(1000).optional().nullable() });

async function decide(req: Request, res: Response, approve: boolean) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
  const parsed = decideSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ message: "Invalid input" });
  const note = parsed.data.note || null;
  if (!approve && !note) return res.status(400).json({ message: "Say why the exception is refused." });
  const admin = req.user!;
  try {
    const done = await prisma.$transaction(async (tx) => {
      const r = await tx.orderBlockException.updateMany({
        where: { id, status: "PENDING" },
        data: { status: approve ? "APPROVED" : "REJECTED", decided_by: admin.id, decided_at: new Date(), decision_note: note },
      });
      if (r.count === 0) return null;
      const row = await tx.orderBlockException.findUniqueOrThrow({ where: { id } });
      const back = !approve && sendsBack(req) ? await recordReturn(tx, { source: "order_block", ref_id: id, note: note!, returned_by: admin.id, user_id: row.requested_by }) : null;
      return { row, back };
    });
    if (!done) return res.status(409).json({ message: "This request was already decided or withdrawn." });
    const { row, back } = done;
    if (back) await tellSentBack(back, admin, `a new order for ${row.client_name}`);
    else if (row.requested_by)
      await notifyUser(
        row.requested_by,
        approve ? `Exception allowed for ${row.client_name}` : `Exception refused for ${row.client_name}`,
        approve
          ? `You may open one order for ${row.client_name} within ${EXCEPTION_DAYS} days.${note ? ` Note: ${note}` : ""}`
          : `Your request for a new order for ${row.client_name} was refused. Reason: ${sentence(note!)}`,
        approve ? "success" : "warning",
        null,
        "/employee/new-order",
      ).catch(() => {});
    return res.json({ exception: row });
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("decideException", err);
    return res.status(500).json({ message: "Internal server error" });
  }
}

export const approveException = (req: Request, res: Response) => decide(req, res, true);
export const rejectException = (req: Request, res: Response) => decide(req, res, false);

/** DELETE /api/order-blocks/exceptions/:id — the requester withdraws a request still waiting. */
export const withdrawException = safely(async (req, res) => {
  const id = dbId(req.params.id);
  if (id === null) return res.status(400).json({ message: "Invalid id" });
  const r = await prisma.orderBlockException.deleteMany({ where: { id, status: "PENDING", requested_by: req.user!.id } });
  if (r.count === 0) return res.status(404).json({ message: "No waiting request of yours with that id." });
  return res.json({ ok: true });
});

/** The block settings and release of a client, as the admin's Order Blocks page shows them. */
const SETTINGS_SELECT = {
  id: true,
  name: true,
  code: true,
  block_orders: true,
  pending_block_days: true,
  payment_block_days: true,
  hold_release_orders: true,
  hold_release_until: true,
  hold_release_note: true,
  ...clientCsms,
} as const;

/** Swap the raw release columns for the release in force, if any. */
function withRelease<T extends { branchCsms: Parameters<typeof csmShown>[0]["branchCsms"]; hold_release_orders: number | null; hold_release_until: Date | null; hold_release_note: string | null }>(c: T) {
  const { hold_release_orders: _o, hold_release_until: _u, hold_release_note: _n, branchCsms, ...rest } = c;
  return { ...rest, csmUser: csmShown({ branchCsms }), release: activeRelease(c) };
}

const settingsSchema = z.object({
  block_orders: z.boolean().optional(),
  pending_block_days: z.number().int().min(0).max(3650).optional(),
  payment_block_days: z.number().int().min(0).max(3650).optional(),
});

/** GET /api/order-blocks/clients — every client's block settings (admin). */
export const listBlockSettings = safely(async (_req, res) => {
  const clients = await prisma.client.findMany({
    where: { is_active: true },
    orderBy: { name: "asc" },
    select: SETTINGS_SELECT,
  });
  return res.json({ clients: clients.map(withRelease) });
});

/** PUT /api/order-blocks/clients/:id — switch the block on or off, or change its days (admin). */
export const updateBlockSettings = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Days must be whole numbers from 0 to 3650." });
  try {
    const client = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      return tx.client.update({
        where: { id },
        data: parsed.data,
        select: SETTINGS_SELECT,
      });
    });
    return res.json({ client: withRelease(client) });
  } catch (err: any) {
    if (err?.code === "P2025") return res.status(404).json({ message: "Client not found" });
    console.error("updateBlockSettings", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const releaseSchema = z
  .object({
    /** How many new orders may be opened while on hold. Null or left out: no count. */
    orders: z.number().int().min(1).max(1000).nullable().optional(),
    /** Last day the release holds (YYYY-MM-DD, end of that day IST). Null or left out: no date. */
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((r) => r.orders != null || r.until != null, { message: "Give a number of orders, a last date, or both." });

/** End of the given day in India (23:59:59.999 IST). */
const endOfDayIST = (day: string) => new Date(`${day}T23:59:59.999+05:30`);

/** PUT /api/order-blocks/clients/:id/release — the admin lets new orders through the hold. */
export const setHoldRelease = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
  const parsed = releaseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { orders, until, note } = parsed.data;
  const untilAt = until ? endOfDayIST(until) : null;
  if (untilAt && untilAt.getTime() < Date.now()) return res.status(400).json({ message: "The last date has already passed." });
  try {
    const client = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      return tx.client.update({
        where: { id },
        data: {
          hold_release_orders: orders ?? null,
          hold_release_until: untilAt,
          hold_release_note: note || null,
          hold_release_by: req.user!.id,
          hold_release_at: new Date(),
        },
        select: SETTINGS_SELECT,
      });
    });
    const what = [orders ? `${orders} new order${orders === 1 ? "" : "s"}` : "new orders", until ? `until ${until}` : null].filter(Boolean).join(" ");
    for (const csmId of new Set(client.branchCsms.flatMap((r) => [r.csm_user_id, r.backup_csm_user_id]))) {
      if (csmId)
        await notifyUser(csmId, `Hold released for ${client.name}`, `The admin allowed ${what}.${note ? ` Note: ${note}` : ""}`, "success", null, "/employee/new-order").catch(() => {});
    }
    return res.json({ client: withRelease(client) });
  } catch (err: any) {
    if (err?.code === "P2025") return res.status(404).json({ message: "Client not found" });
    console.error("setHoldRelease", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** DELETE /api/order-blocks/clients/:id/release — end the release now. */
export const clearHoldRelease = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
  try {
    const client = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      return tx.client.update({
        where: { id },
        data: { hold_release_orders: null, hold_release_until: null, hold_release_note: null, hold_release_by: req.user!.id, hold_release_at: new Date() },
        select: SETTINGS_SELECT,
      });
    });
    return res.json({ client: withRelease(client) });
  } catch (err: any) {
    if (err?.code === "P2025") return res.status(404).json({ message: "Client not found" });
    console.error("clearHoldRelease", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
