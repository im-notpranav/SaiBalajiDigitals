import { csmFilter, isTheirs } from "../utils/csm-cover";
import { backedBy, clientCsms, csmIn, csmShown, openIn, ownedBy } from "../utils/client-owner";
import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { holdsRole, withAnyRole } from "../utils/roles";
import { notifyUser } from "../services/notifications.service";
import { approverLink } from "../services/approval-alerts";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { approversOf } from "../utils/approval-kinds";

/**
 * Borrowing another CSM's client (owner, 2026-12-20). CSM 2 asks for one order on CSM 1's
 * client; CSM 1, or an admin in their place, approves or rejects. The approval is used up by
 * the one order it allows (see csmMayOpenNew in utils/client-owner).
 */

const LINK = "client-access";

const isAdmin = (u: { role: string; extra_roles?: readonly string[] | null }) =>
  holdsRole(u, "ADMIN") || holdsRole(u, "OPERATIONS_HEAD");

const SELECT = {
  id: true,
  status: true,
  reason: true,
  decision_note: true,
  decided_at: true,
  used_at: true,
  created_at: true,
  client: { select: { id: true, name: true, short_name: true } },
  requester: { select: { id: true, name: true } },
  owner: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
  usedOrder: { select: { id: true, order_no: true } },
} as const;

/** Pending first, then newest. */
const ORDER = [{ status: "asc" as const }, { id: "desc" as const }];

/** GET /api/client-access/clients — other CSMs' clients this CSM may ask to borrow. */
export const listBorrowableClients = async (req: Request, res: Response) => {
  try {
    const me = req.user!.id;
    const clients = await prisma.client.findMany({
      where: {
        is_active: true,
        // Someone else's in this branch.
        NOT: { OR: [openIn(), ownedBy(me), backedBy(me)] },
      },
      select: { id: true, name: true, short_name: true, ...clientCsms },
      orderBy: { name: "asc" },
    });
    return res.json(clients.map((c) => ({ id: c.id, name: c.name, short_name: c.short_name, owner: csmShown(c) })));
  } catch (err) {
    console.error("listBorrowableClients", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/client-access — a CSM's asks of others and the asks of them; an admin's asks
 * waiting on anyone, and the last 50 decided.
 */
export const listClientAccess = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    if (isAdmin(user)) {
      const [pending, recent] = await Promise.all([
        prisma.clientAccessRequest.findMany({ where: { status: "PENDING" }, select: SELECT, orderBy: { id: "asc" } }),
        prisma.clientAccessRequest.findMany({ where: { status: { not: "PENDING" } }, select: SELECT, orderBy: { id: "desc" }, take: 50 }),
      ]);
      return res.json({ asked_of_me: pending, my_asks: [], recent: await markReturned("client_access", recent) });
    }
    const [askedOfMe, myAsks] = await Promise.all([
      prisma.clientAccessRequest.findMany({ where: { owner_id: csmFilter(user.id) }, select: SELECT, orderBy: ORDER, take: 50 }),
      prisma.clientAccessRequest.findMany({ where: { requester_id: user.id }, select: SELECT, orderBy: ORDER, take: 50 }),
    ]);
    return res.json({ asked_of_me: await markReturned("client_access", askedOfMe), my_asks: await markReturned("client_access", myAsks), recent: [] });
  } catch (err) {
    console.error("listClientAccess", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const askSchema = z.object({
  client_id: z.number().int().positive(),
  reason: z.string().trim().max(500).optional(),
});

/** POST /api/client-access { client_id, reason? } — a CSM asks for one order on a client. */
export const askClientAccess = async (req: Request, res: Response) => {
  try {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Pick the client to ask for." });
    const user = req.user!;
    const client = await prisma.client.findUnique({
      where: { id: parsed.data.client_id },
      select: { id: true, name: true, is_active: true, ...clientCsms },
    });
    if (!client || !client.is_active) return res.status(404).json({ message: "That client is not in the Master Library." });
    const owner = csmIn(client);
    if (!owner?.csm_user_id || isTheirs(owner.csm_user_id, user.id) || isTheirs(owner.backup_csm_user_id, user.id)) {
      return res.status(400).json({ message: `You can already open orders for ${client.name}.` });
    }
    const open = await prisma.clientAccessRequest.findFirst({
      where: { client_id: client.id, requester_id: user.id, status: { in: ["PENDING", "APPROVED"] } },
      select: { status: true },
    });
    if (open) {
      return res.status(409).json({
        message: open.status === "PENDING"
          ? `You already asked for ${client.name}. Wait for ${owner.csmUser?.name ?? "its CSM"} to answer.`
          : `You already have one order allowed on ${client.name}. Open it from New Order.`,
      });
    }
    const row = await prisma.$transaction(async (tx) => {
      const made = await tx.clientAccessRequest.create({
        data: { client_id: client.id, requester_id: user.id, owner_id: owner.csm_user_id, reason: parsed.data.reason || null },
        select: SELECT,
      });
      await resolveReturn(tx, req, "client_access", made.id);
      return made;
    });
    const why = parsed.data.reason ? ` Reason: ${parsed.data.reason}` : "";
    await notifyUser(owner.csm_user_id, `${user.name} asks for one order on ${client.name}`, `Approve or reject it in Client Access.${why}`, "warning", null, `${LINK}/${row.id}`).catch(() => {});
    // An admin may answer in the CSM's place, as when the CSM is on leave. The Operations Head
    // is told too (2026-12-12), to watch only.
    if (!owner.csmUser?.is_active) {
      const admins = await prisma.user.findMany({ where: { ...withAnyRole(["ADMIN", "OPERATIONS_HEAD"]), is_active: true }, select: { id: true, role: true, extra_roles: true } });
      const approvers = await approversOf(["CLIENT_ACCESS"], [user.id]);
      for (const a of approvers) {
        await notifyUser(a.id, `${user.name} asks for one order on ${client.name}`, `Its CSM is not active. Approve or reject it in Approvals.${why}`, "warning", null, approverLink(`client_access/${row.id}`)).catch(() => {});
      }
      const told = new Set(approvers.map((a) => a.id));
      for (const a of admins.filter((x) => !told.has(x.id))) {
        if (a.id === user.id) { await notifyUser(a.id,"Reviewer needed","Your client access request is waiting for another reviewer.","warning",null, `${LINK}/${row.id}`); continue; }
        await notifyUser(a.id, `${user.name} asks for one order on ${client.name}`, holdsRole(a, "ADMIN") ? `Its CSM is not active. Approve or reject it in Approvals.${why}` : `Its CSM is not active, so an Admin will answer. For your information.${why}`, "warning", null, `${LINK}/${row.id}`).catch(() => {});
      }
    }
    return res.status(201).json(row);
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("askClientAccess", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const decideSchema = z.object({ note: z.string().trim().max(500).optional() });

/** POST /api/client-access/:id/approve | /reject { note?, send_back? } — the client's CSM or an admin. */
export const decideClientAccess = (approve: boolean) => async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    if (!Number.isInteger(id) || !parsed.success) return res.status(400).json({ message: "Invalid request." });
    const user = req.user!;
    const row = await prisma.clientAccessRequest.findUnique({
      where: { id },
      select: { id: true, status: true, owner_id: true, requester_id: true, client: { select: { name: true } } },
    });
    if (!row) return res.status(404).json({ message: "That ask was not found." });
    if (row.requester_id === user.id) return res.status(403).json({message:"Another reviewer must decide your request."});
    if (!isTheirs(row.owner_id, user.id) && !isAdmin(user)) {
      return res.status(403).json({ message: "Only the client's CSM or an admin can answer this ask." });
    }
    if (!approve && !parsed.data.note) return res.status(400).json({ message: "Say why, so they know what to do instead." });
    const { count, back } = await prisma.$transaction(async (tx) => {
      const { count } = await tx.clientAccessRequest.updateMany({
        where: { id, status: "PENDING" },
        data: { status: approve ? "APPROVED" : "REJECTED", decided_by: user.id, decided_at: new Date(), decision_note: parsed.data.note || null },
      });
      const back = count && !approve && sendsBack(req) ? await recordReturn(tx, { source: "client_access", ref_id: id, note: parsed.data.note!, returned_by: user.id, user_id: row.requester_id }) : null;
      return { count, back };
    });
    if (count === 0) return res.status(409).json({ message: "This ask was already answered or withdrawn." });
    if (back) await tellSentBack(back, user, `one order on ${row.client.name}`);
    else await notifyUser(
      row.requester_id,
      approve ? `You may open one order for ${row.client.name}` : `Your ask for ${row.client.name} was turned down`,
      approve
        ? `${user.name} approved it. Open the order from New Order; the approval ends with that one order.`
        : `${user.name} turned down your request for one order. Reason: ${parsed.data.note}`,
      approve ? "success" : "warning",
      null,
      `${LINK}/${row.id}`,
    ).catch(() => {});
    const updated = await prisma.clientAccessRequest.findUniqueOrThrow({ where: { id }, select: SELECT });
    return res.json(updated);
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("decideClientAccess", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/client-access/:id/cancel — the asker withdraws an ask or an unused approval. */
export const cancelClientAccess = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid request." });
    const { count } = await prisma.clientAccessRequest.updateMany({
      where: { id, requester_id: req.user!.id, status: { in: ["PENDING", "APPROVED"] } },
      data: { status: "CANCELLED" },
    });
    if (count === 0) return res.status(409).json({ message: "Nothing to withdraw: it was answered, used or withdrawn already." });
    return res.json({ ok: true });
  } catch (err) {
    console.error("cancelClientAccess", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
