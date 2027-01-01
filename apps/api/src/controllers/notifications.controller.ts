import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { PUSH_ENABLED, VAPID_PUBLIC_KEY } from "../utils/config";
import { NOT_CHAT_NEWS } from "../services/chat";
import { isPushEndpoint } from "../services/push.service";
import { withShortClients } from "../utils/client-short-names";

/** Read notifications stay in the list this long; unread ones stay until read (owner, 2026-12-20). */
const KEEP_READ_DAYS = 30;
const MAX_UNREAD = 200;
const MAX_READ = 100;

/**
 * GET /api/notifications — unread first, then read, each newest first (owner, 2026-12-20).
 * Read ones older than 30 days drop off. Chat has its own count (owner, 2027-01-01).
 */
export const getMyNotifications = async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const since = new Date(Date.now() - KEEP_READ_DAYS * 24 * 60 * 60 * 1000);
    const [unread, read] = await Promise.all([
      prisma.notification.findMany({ where: { user_id: userId, read: false, ...NOT_CHAT_NEWS }, orderBy: { created_at: "desc" }, take: MAX_UNREAD }),
      prisma.notification.findMany({
        where: { user_id: userId, read: true, created_at: { gte: since }, ...NOT_CHAT_NEWS },
        orderBy: { created_at: "desc" },
        take: MAX_READ,
      }),
    ]);
    const notes = [...unread, ...read];
    // Accounts read full client names everywhere (owner, 2026-12-25).
    return res.status(200).json({ notifications: req.user!.role === "ACCOUNTS" ? notes : await withShortClients(notes) });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const markOneAsRead = async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const id = parseInt(req.params.id as string, 10);
    if (Number.isNaN(id)) return res.status(400).json({ message: "Invalid notification id" });
    // Scope to the caller's own notifications so one user can't touch another's.
    await prisma.notification.updateMany({
      where: { id, user_id: userId },
      data: { read: true },
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const idsSchema = z.object({ ids: z.array(z.number().int().positive()).min(1).max(MAX_UNREAD) });

/** PUT /api/notifications/read — marks the ones the person has seen in the list (owner, 2026-12-20). */
export const markSeenAsRead = async (req: Request, res: Response) => {
  try {
    const parsed = idsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Say which notifications were seen." });
    await prisma.notification.updateMany({
      where: { id: { in: parsed.data.ids }, user_id: req.user!.id, read: false },
      data: { read: true },
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const markAllAsRead = async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    await prisma.notification.updateMany({
      where: { user_id: userId, read: false },
      data: { read: true },
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// ─── Push alerts on this person's phones and browsers ───────────────────────

/** The public key a browser needs to sign up for push alerts; null while push is off. */
export const getPushKey = (_req: Request, res: Response) =>
  res.status(200).json({ key: PUSH_ENABLED ? VAPID_PUBLIC_KEY : null });

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

/**
 * Turns push alerts on for this device. The endpoint is unique per device, so a phone someone
 * else used before moves to whoever is signed in now and stops getting the other person's alerts.
 */
export const savePushSubscription = async (req: Request, res: Response) => {
  try {
    const parsed = subscriptionSchema.safeParse(req.body);
    if (!parsed.success || !isPushEndpoint(parsed.data.endpoint)) {
      return res.status(400).json({ message: "This browser's push address was not accepted." });
    }
    const { endpoint, keys } = parsed.data;
    const user_agent = String(req.get("user-agent") ?? "").slice(0, 300) || null;
    await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: { endpoint, p256dh: keys.p256dh, auth: keys.auth, user_agent, user_id: req.user!.id },
      update: { p256dh: keys.p256dh, auth: keys.auth, user_agent, user_id: req.user!.id },
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/notifications/push/test — sends this person a test alert, so they can see alerts
 * reach this laptop or phone. It is an ordinary notification, so the push follows it.
 */
export const sendTestAlert = async (req: Request, res: Response) => {
  try {
    if (!PUSH_ENABLED) return res.status(503).json({ message: "Alerts are not set up on the server yet." });
    const devices = await prisma.pushSubscription.count({ where: { user_id: req.user!.id } });
    if (devices === 0) return res.status(400).json({ message: "Turn on alerts on this device first." });
    await prisma.notification.create({
      data: { user_id: req.user!.id, title: "Test alert", body: "Alerts reach this device.", kind: "success", link: "notifications" },
    });
    return res.status(200).json({ success: true, devices });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Turns push alerts off for this device (also called on sign-out). Only the caller's own row. */
export const deletePushSubscription = async (req: Request, res: Response) => {
  try {
    const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : "";
    if (endpoint) await prisma.pushSubscription.deleteMany({ where: { endpoint, user_id: req.user!.id } });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
