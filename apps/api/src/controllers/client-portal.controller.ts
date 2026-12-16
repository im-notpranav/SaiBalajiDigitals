import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { PASSWORD_HASH_ROUNDS } from "../utils/passwords";

/**
 * The client dashboard (owner, 2026-12-16). A CLIENT login is linked to one client and sees only
 * that client's orders: stores, lines and where each line is. No rates, amounts or staff names.
 * auth.middleware.ts refuses a CLIENT every other route, so nothing else can leak.
 *
 * The Admin makes and manages the logins here too (the /logins routes).
 */

const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
const serverError = (res: Response, where: string, err: unknown) => {
  console.error(`[client-portal] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};

/** The client this login belongs to, or null (then the login sees nothing). */
async function clientOf(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { client: { select: { id: true, name: true } } } });
  return u?.client ?? null;
}

const nameIs = (name: string) => ({ client_name: { equals: name, mode: "insensitive" as const } });

/** Where a line is, in the client's words. */
function lineStage(i: { started_at: Date | null; production_completed: boolean }, installedAt: Date | null) {
  if (installedAt) return "Installed";
  if (i.production_completed) return "Printed, to be fitted";
  if (i.started_at) return "Printing";
  return "Received";
}

function orderStage(status: string, stores: { installed_at: Date | null }[]) {
  if (status !== "Active" && status !== "Pending") return status === "Installed" ? "Installed" : "Completed";
  const done = stores.filter((s) => s.installed_at).length;
  if (stores.length && done === stores.length) return "Installed";
  return done ? `In progress (${done} of ${stores.length} stores fitted)` : "In progress";
}

const ORDER = {
  id: true,
  order_no: true,
  date: true,
  po_number: true,
  status: true,
  stores: {
    orderBy: { s_no: "asc" as const },
    select: {
      id: true,
      s_no: true,
      store_name: true,
      location: true,
      po_number: true,
      installed_at: true,
      items: {
        orderBy: { s_no: "asc" as const },
        select: { id: true, s_no: true, media: true, width_inches: true, height_inches: true, qty: true, total_sft: true, started_at: true, production_completed: true },
      },
    },
  },
};

const loadOrders = (clientName: string, where: object = {}) =>
  prisma.order.findMany({ where: { AND: [nameIs(clientName), { merged_into_id: null }, where] }, orderBy: { date: "desc" }, take: 500, select: ORDER });
type Loaded = Awaited<ReturnType<typeof loadOrders>>[number];

function view(o: Loaded) {
  const lines = o.stores.flatMap((s) => s.items);
  return {
    id: o.id,
    order_no: o.order_no,
    date: o.date,
    po_number: o.po_number,
    stage: orderStage(o.status, o.stores),
    store_count: o.stores.length,
    stores_installed: o.stores.filter((s) => s.installed_at).length,
    line_count: lines.length,
    total_sft: lines.reduce((t, i) => t + Number(i.total_sft), 0),
    stores: o.stores.map((s) => ({
      id: s.id,
      s_no: s.s_no,
      store_name: s.store_name,
      location: s.location,
      po_number: s.po_number,
      installed_at: s.installed_at,
      items: s.items.map((i) => ({
        id: i.id,
        s_no: i.s_no,
        media: i.media,
        width_in: Number(i.width_inches),
        height_in: Number(i.height_inches),
        qty: Number(i.qty),
        total_sft: Number(i.total_sft),
        stage: lineStage(i, s.installed_at),
      })),
    })),
  };
}

export async function myOrders(req: Request, res: Response) {
  try {
    const client = await clientOf(req);
    if (!client) return res.json({ client: null, orders: [], summary: { orders: 0, in_progress: 0, installed: 0, stores: 0 } });
    const orders = (await loadOrders(client.name)).map(view);
    const done = (o: ReturnType<typeof view>) => o.stage === "Installed" || o.stage === "Completed";
    res.json({
      client,
      orders,
      summary: {
        orders: orders.length,
        in_progress: orders.filter((o) => !done(o)).length,
        installed: orders.filter(done).length,
        stores: orders.reduce((t, o) => t + o.store_count, 0),
      },
    });
  } catch (err) {
    serverError(res, "orders", err);
  }
}

export async function myOrder(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, "Invalid order.");
  try {
    const client = await clientOf(req);
    if (!client) return fail(res, 404, "Order not found.");
    const [o] = await loadOrders(client.name, { id });
    if (!o) return fail(res, 404, "Order not found.");
    res.json(view(o));
  } catch (err) {
    serverError(res, "order", err);
  }
}

/* ------------------------------------------------------------------ Admin: the logins */

export async function listLogins(_req: Request, res: Response) {
  try {
    const rows = await prisma.user.findMany({
      where: { role: "CLIENT", deleted_at: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true, username: true, phone: true, email: true, is_active: true, last_login_at: true, client: { select: { id: true, name: true } } },
    });
    res.json({ logins: rows });
  } catch (err) {
    serverError(res, "logins", err);
  }
}

const username = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(
    z
      .string()
      .regex(/^[A-Z0-9_]{3,50}$/, "Username: 3 to 50 letters, numbers or underscores")
      .refine((v) => !v.startsWith("DELETED_"), "Pick another username"),
  );

const loginBody = z.object({
  client_id: z.number().int().positive(),
  name: z.string().trim().min(1, "Enter the person's name").max(100),
  username,
  password: z.string().min(8, "The password needs at least 8 characters").optional(),
  phone: z.string().trim().max(20).optional().nullable(),
  email: z.union([z.literal(""), z.string().trim().email("Enter a valid email").max(200)]).optional().nullable(),
  is_active: z.boolean().optional(),
});

export async function saveLogin(req: Request, res: Response) {
  const id = req.params.id ? Number(req.params.id) : null;
  if (id !== null && (!Number.isInteger(id) || id < 1)) return fail(res, 400, "Invalid login.");
  const parsed = loginBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid details.");
  const b = parsed.data;
  if (!id && !b.password) return fail(res, 400, "Set a password for the new login.");
  try {
    const client = await prisma.client.findUnique({ where: { id: b.client_id }, select: { id: true } });
    if (!client) return fail(res, 400, "Pick a client from the list.");
    const taken = await prisma.user.findFirst({ where: { username: b.username, ...(id ? { NOT: { id } } : {}) }, select: { id: true } });
    if (taken) return fail(res, 409, "That username is taken.");
    const hashed = b.password ? await bcrypt.hash(b.password, PASSWORD_HASH_ROUNDS) : null;
    const data = {
      name: b.name,
      username: b.username,
      client_id: b.client_id,
      phone: b.phone || null,
      email: b.email || null,
      ...(b.is_active === undefined ? {} : { is_active: b.is_active }),
      ...(hashed ? { password: hashed, password_changed_at: new Date() } : {}),
    };
    if (id) {
      const old = await prisma.user.findFirst({ where: { id, role: "CLIENT", deleted_at: null }, select: { id: true } });
      if (!old) return fail(res, 404, "Login not found.");
      await prisma.user.update({ where: { id }, data });
    } else {
      await prisma.user.create({ data: { ...data, role: "CLIENT", password: hashed! } });
    }
    res.status(id ? 200 : 201).json({ ok: true });
  } catch (err) {
    serverError(res, "save login", err);
  }
}
