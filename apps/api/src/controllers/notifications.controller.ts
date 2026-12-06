import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { PUSH_ENABLED, VAPID_PUBLIC_KEY } from "../utils/config";
import { isPushEndpoint } from "../services/push.service";

export const getMyNotifications = async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const notifications = await prisma.notification.findMany({
      where: { user_id: userId },
      orderBy: { created_at: "desc" },
      take: 50,
    });
    return res.status(200).json({ notifications });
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
