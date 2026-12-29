import type { Request, Response } from "express";
import type { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";

/**
 * Each person's own menu (owner, 2026-12-29): their favourites, the order of their pages, and how
 * often each page is opened. Kept per role, as a person with two roles has two menus. Only page
 * addresses are kept: the web ignores any that has since left the role's menu.
 */

/** A menu page's address, such as "/admin/orders" or "/cost-control/requests/to-pay". */
const PAGE = /^\/[a-z0-9-]+(\/[a-z0-9-]+){0,3}$/;
const page = z.string().max(80).regex(PAGE, "That is not a page of the menu.");
/** The longest menu has close to fifty pages. */
const MAX_PAGES = 80;
const pages = z.array(page).max(MAX_PAGES).transform((all) => [...new Set(all)]);

const preferenceSchema = z.object({ favourites: pages, ordered: pages });
const useSchema = z.object({ path: page });

/** An open counts half as much after this many days, so old habits make way for new ones. */
const HALF_LIFE_DAYS = 14;
const DAY_MS = 86_400_000;

const me = (req: Request) => ({ user_id: req.user!.id, role: req.user!.role as Role });

/** GET /api/nav: favourites, the order chosen, and the pages used, the most used and recent first. */
export const getNav = async (req: Request, res: Response) => {
  try {
    const [saved, uses] = await Promise.all([
      prisma.navPreference.findUnique({ where: { user_id_role: me(req) } }),
      prisma.navUse.findMany({ where: me(req), select: { path: true, uses: true, last_at: true } }),
    ]);
    const now = Date.now();
    const weight = (u: { uses: number; last_at: Date }) => u.uses * 0.5 ** ((now - u.last_at.getTime()) / DAY_MS / HALF_LIFE_DAYS);
    const used = uses.sort((a, b) => weight(b) - weight(a) || b.last_at.getTime() - a.last_at.getTime()).map((u) => u.path);
    return res.json({ favourites: saved?.favourites ?? [], ordered: saved?.ordered ?? [], used });
  } catch (err) {
    console.error("getNav", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** PUT /api/nav {favourites, ordered}: the whole of both lists. Two empty lists reset the menu. */
export const saveNav = async (req: Request, res: Response) => {
  const parsed = preferenceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  try {
    const data = parsed.data;
    const saved = await prisma.navPreference.upsert({ where: { user_id_role: me(req) }, create: { ...me(req), ...data }, update: data });
    return res.json({ favourites: saved.favourites, ordered: saved.ordered });
  } catch (err) {
    console.error("saveNav", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/nav/use {path}: one more opening of a page. */
export const recordUse = async (req: Request, res: Response) => {
  const parsed = useSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "That is not a page of the menu." });
  try {
    const who = me(req);
    const row = await prisma.navUse.upsert({
      where: { user_id_role_path: { ...who, path: parsed.data.path } },
      create: { ...who, path: parsed.data.path },
      update: { uses: { increment: 1 }, last_at: new Date() },
      select: { uses: true },
    });
    // Only a page never opened before can take the person past the limit.
    if (row.uses === 1) {
      const extra = await prisma.navUse.findMany({ where: who, orderBy: { last_at: "desc" }, skip: MAX_PAGES, select: { path: true } });
      if (extra.length) await prisma.navUse.deleteMany({ where: { ...who, path: { in: extra.map((e) => e.path) } } });
    }
    return res.status(204).end();
  } catch (err) {
    console.error("recordUse", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
