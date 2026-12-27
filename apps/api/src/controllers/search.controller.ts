import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { OMS_ROLES } from "../utils/roles";
import { filteredOrders } from "./orders.controller";

/**
 * GET /api/search?q= — records for the menu's search box (owner, 2026-12-27): orders, clients,
 * people, vehicles and fuel cards. Each role gets only what its own pages already list, and no
 * figures: a hit is a name to click, and the page it opens does its own checks.
 */

const PER_KIND = 5;

interface Hit {
  kind: "order" | "client" | "user" | "field_staff" | "vehicle" | "fuel_card";
  id: number;
  title: string;
  detail: string;
}

export const searchRecords = async (req: Request, res: Response) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    if (q.length < 2) return res.json({ hits: [] });
    const user = req.user!;
    const role = user.role;
    // The Operations Head reads as the Admin, but Master Library is closed to them.
    const admin = role === "ADMIN" && !user.view_only;
    const pm = role === "OPERATION_MANAGER";
    const has = { contains: q, mode: "insensitive" as const };

    const orders = async (): Promise<Hit[]> => {
      if (role !== "DESIGNER" && !(OMS_ROLES as readonly string[]).includes(role)) return [];
      const rows = await prisma.order.findMany({
        where: await filteredOrders(req, { q, section: "all" }),
        select: { id: true, order_no: true, client_name: true },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: PER_KIND,
      });
      return rows.map((o) => ({ kind: "order", id: o.id, title: o.order_no, detail: o.client_name }));
    };

    const clients = async (): Promise<Hit[]> => {
      if (!admin && role !== "CSM") return [];
      const rows = await prisma.client.findMany({
        // Archived ones sit behind another view of both lists, so a link could not show them.
        where: { is_active: true, OR: [{ name: has }, { short_name: has }, { code: has }], ...(role === "CSM" ? { csm_user_id: user.id } : {}) },
        select: { id: true, name: true, code: true },
        orderBy: { name: "asc" },
        take: PER_KIND,
      });
      return rows.map((c) => ({ kind: "client", id: c.id, title: c.name, detail: c.code ?? "" }));
    };

    const people = async (): Promise<Hit[]> => {
      if (!admin && !pm) return [];
      const field = ["PASTER", "HELPER", "DRIVER"] as const;
      const where: Prisma.UserWhereInput = {
        role: pm ? { in: [...field] } : { not: "CLIENT" },
        OR: [{ name: has }, { username: has }, { emp_code: has }],
      };
      const rows = await prisma.user.findMany({ where, select: { id: true, name: true, username: true, is_active: true }, orderBy: [{ is_active: "desc" }, { name: "asc" }], take: PER_KIND });
      return rows.map((u) => ({ kind: pm ? "field_staff" : "user", id: u.id, title: u.name, detail: `@${u.username}${u.is_active ? "" : " · Inactive"}` }));
    };

    const vehicles = async (): Promise<Hit[]> => {
      if (!admin && !pm) return [];
      const rows = await prisma.vehicle.findMany({
        where: { OR: [{ reg_no: has }, { type: has }, { driver_name: has }, { usualDriver: { name: has } }] },
        select: { id: true, reg_no: true, type: true, driver_name: true, usualDriver: { select: { name: true } } },
        orderBy: [{ is_active: "desc" }, { reg_no: "asc" }],
        take: PER_KIND,
      });
      return rows.map((v) => ({ kind: "vehicle", id: v.id, title: v.reg_no, detail: [v.type, v.usualDriver?.name ?? v.driver_name].filter(Boolean).join(" · ") }));
    };

    const cards = async (): Promise<Hit[]> => {
      if (!admin && role !== "COST_CONTROL_MANAGER") return [];
      const rows = await prisma.fuelCard.findMany({ where: { OR: [{ short_name: has }, { bank_name: has }] }, orderBy: [{ is_active: "desc" }, { short_name: "asc" }], take: PER_KIND });
      return rows.map((c) => ({ kind: "fuel_card", id: c.id, title: c.short_name, detail: c.bank_name }));
    };

    const found = await Promise.all([orders(), clients(), people(), vehicles(), cards()]);
    return res.json({ hits: found.flat() });
  } catch (err) {
    console.error("searchRecords", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
