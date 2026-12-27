import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { fuelCardSchema } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";

/**
 * Credit cards that pay for fuel (owner, 2026-12-27). The Admin and Cost Control add them and give
 * them to vehicles; the Production Manager gives them out on the vehicle's own form
 * (masters.controller.ts) and only reads this list. Card numbers are never asked for or kept.
 */

const include = {
  vehicles: { select: { vehicle: { select: { id: true, reg_no: true, type: true, is_active: true } } }, orderBy: { id: "asc" } },
} satisfies Prisma.FuelCardInclude;
type Row = Prisma.FuelCardGetPayload<{ include: typeof include }>;

const out = (c: Row) => ({
  id: c.id,
  bank_name: c.bank_name,
  short_name: c.short_name,
  is_active: c.is_active,
  vehicles: c.vehicles.map((l) => l.vehicle),
});

class BadVehicle extends Error {}

function failed(res: Response, err: any) {
  // The index is on lower(short_name), so Prisma may report it as a raw database error.
  if (err?.code === "P2002" || String(err?.message ?? "").includes("FuelCard_short_name_lower_key")) {
    return res.status(409).json({ message: "Another credit card already has that short name." });
  }
  if (err?.code === "P2025") return res.status(404).json({ message: "Credit card not found." });
  if (err instanceof BadVehicle) return res.status(400).json({ message: "One of these vehicles is not in use. Reload and try again." });
  console.error("fuel cards", err);
  return res.status(500).json({ message: "Internal server error" });
}

const asUser = <T>(userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
    return fn(tx);
  });

/** Makes `ids` the card's vehicles. One no longer in use may stay on it, but not be added. */
async function setCardVehicles(tx: Prisma.TransactionClient, cardId: number, ids: number[] | undefined) {
  if (!ids) return;
  const held = new Set((await tx.vehicleFuelCard.findMany({ where: { card_id: cardId }, select: { vehicle_id: true } })).map((l) => l.vehicle_id));
  const added = [...new Set(ids)].filter((id) => !held.has(id));
  if (added.length && (await tx.vehicle.count({ where: { id: { in: added }, is_active: true } })) !== added.length) throw new BadVehicle();
  await tx.vehicleFuelCard.deleteMany({ where: { card_id: cardId, vehicle_id: { notIn: ids } } });
  if (added.length) await tx.vehicleFuelCard.createMany({ data: added.map((vehicle_id) => ({ vehicle_id, card_id: cardId })), skipDuplicates: true });
}

/** GET /api/fuel-cards: every card with its vehicles, and the vehicles a card may be given to. */
export const listFuelCards = async (_req: Request, res: Response) => {
  try {
    const [cards, vehicles] = await Promise.all([
      prisma.fuelCard.findMany({ include, orderBy: { short_name: "asc" } }),
      prisma.vehicle.findMany({ where: { is_active: true }, select: { id: true, reg_no: true, type: true, is_active: true }, orderBy: { reg_no: "asc" } }),
    ]);
    return res.json({ cards: cards.map(out), vehicles });
  } catch (err) {
    return failed(res, err);
  }
};

/** POST /api/fuel-cards {bank_name, short_name, vehicle_ids?} */
export const createFuelCard = async (req: Request, res: Response) => {
  const parsed = fuelCardSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
  const { vehicle_ids, ...data } = parsed.data;
  try {
    const card = await asUser(req.user!.id, async (tx) => {
      const { id } = await tx.fuelCard.create({ data, select: { id: true } });
      await setCardVehicles(tx, id, vehicle_ids);
      return tx.fuelCard.findUniqueOrThrow({ where: { id }, include });
    });
    return res.status(201).json({ card: out(card) });
  } catch (err) {
    return failed(res, err);
  }
};

/** PATCH /api/fuel-cards/:id: names, in use or not, and its vehicles. */
export const updateFuelCard = async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id" });
  const parsed = fuelCardSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
  const { vehicle_ids, ...data } = parsed.data;
  try {
    const card = await asUser(req.user!.id, async (tx) => {
      await tx.fuelCard.update({ where: { id }, data, select: { id: true } });
      await setCardVehicles(tx, id, vehicle_ids);
      return tx.fuelCard.findUniqueOrThrow({ where: { id }, include });
    });
    return res.json({ card: out(card) });
  } catch (err) {
    return failed(res, err);
  }
};
