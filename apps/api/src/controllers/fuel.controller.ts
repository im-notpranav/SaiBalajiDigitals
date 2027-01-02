import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { holdsRole } from "../utils/roles";
import { todayIst } from "../utils/report-range";
import { MIN_KMPL, vehicleMileage } from "../utils/fuel";
import { randomUUID } from "node:crypto";
import { objectStore } from "../utils/object-store";
import { detectFileType } from "../utils/payment-files";
import { notifyRole } from "../services/notifications.service";

/**
 * Fuel Refill (owner, 2026-12-20 and 2026-12-28). A driver enters each fill: vehicle, odometer,
 * litres, amount, whether the tank was filled full, and four photos (PHOTO_KINDS). Mileage comes
 * from utils/fuel.ts; below MIN_KMPL the fill is red and the Admin is told. The Admin and
 * the Production Manager see every vehicle by month; the Operations Head reads as the Admin.
 */

const isDriverOnly = (u: { role: string; extra_roles?: readonly string[] | null }) =>
  !holdsRole(u, "ADMIN") && !holdsRole(u, "OPERATION_MANAGER") && !holdsRole(u, "OPERATIONS_HEAD");

const num = (d: unknown) => Number(d ?? 0);
const round = (n: number) => Math.round(n * 100) / 100;

/** The meter, the pump at zero, the pump when done, and the bill paid by the company credit card. */
const PHOTO_KINDS = ["METER", "PUMP_ZERO", "PUMP_FULL", "BILL"] as const;
type PhotoKind = (typeof PHOTO_KINDS)[number];
const PHOTO_LABEL: Record<PhotoKind, string> = {
  METER: "the vehicle's meter",
  PUMP_ZERO: "the pump at zero",
  PUMP_FULL: "the pump after filling",
  BILL: "the bill",
};
/** These show the amount, which the Production Manager does not see. */
const COST_PHOTOS: readonly string[] = ["PUMP_FULL", "BILL"];
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const hidesCosts = (u: { role: string }) => u.role === "OPERATION_MANAGER";

/** A driver may enter a fill this many days back at most; the office may enter any date. */
const DRIVER_BACKDATE_DAYS = 30;
/** A reading this far above the last one is almost surely a typing slip. */
const MAX_JUMP_KM = 5000;

// Prefer vehicles booked on the actual fill date. When no trip is recorded,
// fall back to the driver's usual active vehicle. Multiple assignments are valid.
async function driverVehicles(id: number, day: string) {
  const date = new Date(day + "T00:00:00Z");
  const jobs = await prisma.workJob.findMany({
    where: { members: { some: { user_id: id, slot_role: "DRIVER" } }, status: { not: "CANCELLED" },
      start_date: { lte: date }, end_date: { gte: date }, vehicle: { is_active: true } },
    select: { vehicle_id: true },
  });
  if (jobs.length) return new Set(jobs.map(j => j.vehicle_id));
  return new Set((await prisma.vehicle.findMany({where: {is_active:true, usual_driver_id:id}, select:{id:true}})).map(v=>v.id));
}

/** GET /api/fuel/vehicles — active vehicles, each with its last odometer reading. */
export const listFuelVehicles = async (req: Request, res: Response) => {
  try {
    const [vehicles, last] = await Promise.all([
      prisma.vehicle.findMany({
        where: { is_active: true },
        select: { id: true, reg_no: true, type: true, usual_driver_id: true },
        orderBy: { reg_no: "asc" },
      }),
      prisma.fuelFill.groupBy({ by: ["vehicle_id"], _max: { odometer_km: true } }),
    ]);
    const lastKm = new Map(last.map((l) => [l.vehicle_id, l._max.odometer_km]));
    const day = typeof req.query.date === "string" ? req.query.date : todayIst();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))) return res.status(400).json({ message: "Invalid date." });
    const assigned = await driverVehicles(req.user!.id, day);
    return res.json(
      vehicles
        .map((v) => ({ ...v, last_km: lastKm.get(v.id) ?? null, mine: assigned.has(v.id) }))
        // The driver's own vehicle first.
        .sort((a, b) => Number(b.mine) - Number(a.mine)),
    );
  } catch (err) {
    console.error("listFuelVehicles", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const monthRange = (month: string | undefined) => {
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : todayIst().slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  const from = new Date(Date.UTC(y, mo - 1, 1));
  const to = new Date(Date.UTC(y, mo, 1));
  return { month: m, from, to };
};

/**
 * GET /api/fuel?month=YYYY-MM&vehicle_id= — a driver gets their own last 60 fills; the office
 * gets the month's fills of every vehicle (or one) and a line per vehicle.
 */
export const listFuel = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const driver = isDriverOnly(user);
    const { month, from, to } = monthRange(typeof req.query.month === "string" ? req.query.month : undefined);
    const vehicleId = Number(req.query.vehicle_id) || undefined;

    // The fills to show.
    const shown = await prisma.fuelFill.findMany({
      where: driver
        ? { driver_id: user.id }
        : { filled_on: { gte: from, lt: to }, ...(vehicleId ? { vehicle_id: vehicleId } : {}) },
      select: {
        id: true,
        vehicle_id: true,
        filled_on: true,
        odometer_km: true,
        litres: true,
        amount: true,
        full_tank: true,
        bill_no: true,
        voucher_no: true,
        notes: true,
        substitution_reason: true,
        created_at: true,
        driver_id: true,
        vehicle: { select: { id: true, reg_no: true, type: true } },
        driver: { select: { id: true, name: true } },
        photos: { select: { kind: true } },
      },
      orderBy: [{ filled_on: "desc" }, { odometer_km: "desc" }],
      take: driver ? 60 : 2000,
    });

    // Mileage needs each vehicle's whole run of fills, not only the ones shown.
    const vehicleIds = [...new Set(shown.map((f) => f.vehicle_id))];
    const all = vehicleIds.length
      ? await prisma.fuelFill.findMany({
          where: { vehicle_id: { in: vehicleIds } },
          select: { id: true, vehicle_id: true, odometer_km: true, litres: true, full_tank: true },
        })
      : [];
    const byVehicle = new Map<number, typeof all>();
    for (const f of all) byVehicle.set(f.vehicle_id, [...(byVehicle.get(f.vehicle_id) ?? []), f]);
    const mileage = new Map<number, ReturnType<typeof vehicleMileage>["rows"][number]>();
    const averages = new Map<number, number | null>();
    for (const [vid, fills] of byVehicle) {
      const r = vehicleMileage(fills.map((f) => ({ ...f, litres: num(f.litres) })));
      averages.set(vid, r.average);
      for (const row of r.rows) mileage.set(row.id, row);
    }

    const fills = shown.map((f) => {
      const m = mileage.get(f.id);
      return {
        id: f.id,
        vehicle: f.vehicle,
        driver: f.driver,
        filled_on: f.filled_on.toISOString().slice(0, 10),
        odometer_km: f.odometer_km,
        litres: num(f.litres),
        amount: num(f.amount),
        full_tank: f.full_tank,
        bill_no: f.bill_no,
        voucher_no: f.voucher_no,
        notes: f.notes,
        substitution_reason: f.substitution_reason,
        km: m?.km ?? null,
        kmpl: m?.kmpl ?? null,
        low: m?.low ?? false,
        photos: PHOTO_KINDS.filter((k) => f.photos.some((p) => p.kind === k) && !(hidesCosts(user) && COST_PHOTOS.includes(k))),
        // A driver may take back their own entry on the day it was made.
        can_delete: !driver || (f.driver_id === user.id && Date.now() - f.created_at.getTime() < 86_400_000),
      };
    });

    // A line per vehicle for the fills shown: km and litres only where mileage is known.
    const lines = new Map<number, { id: number; reg_no: string; type: string; fills: number; km: number; litres: number; mileage_litres: number; amount: number; low: number }>();
    for (const f of fills) {
      const l = lines.get(f.vehicle.id) ?? { ...f.vehicle, fills: 0, km: 0, litres: 0, mileage_litres: 0, amount: 0, low: 0 };
      l.fills += 1;
      l.litres += f.litres;
      l.amount += f.amount;
      if (f.kmpl !== null && f.km !== null) {
        l.km += f.km;
        l.mileage_litres += f.km / f.kmpl;
      }
      if (f.low) l.low += 1;
      lines.set(f.vehicle.id, l);
    }
    const vehicles = [...lines.values()]
      .map(({ mileage_litres, ...l }) => ({
        ...l,
        litres: round(l.litres),
        amount: round(l.amount),
        kmpl: mileage_litres > 0 ? round(l.km / mileage_litres) : null,
        average_kmpl: averages.get(l.id) ?? null,
        per_km: l.km > 0 ? round(l.amount / l.km) : null,
      }))
      .sort((a, b) => a.reg_no.localeCompare(b.reg_no));

    if (hidesCosts(user)) {
      return res.json({ month, min_kmpl: MIN_KMPL, hide_costs: true,
        vehicles: vehicles.map(({amount, per_km, ...v}) => v),
        fills: fills.map(({amount, notes, ...f}) => f),
      });
    }
    return res.json({ month: driver ? null : month, min_kmpl: MIN_KMPL, vehicles, fills });
  } catch (err) {
    console.error("listFuel", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const fillSchema = z.object({
  vehicle_id: z.number().int().positive(),
  filled_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  odometer_km: z.number().int().positive().max(9_999_999),
  litres: z.number().positive().max(500),
  amount: z.number().positive().max(100_000),
  full_tank: z.boolean().default(true),
  /** As printed on the pump's paper; both optional (owner, 2027-01-02). */
  bill_no: z.string().trim().max(40, "The bill number is too long.").nullish(),
  voucher_no: z.string().trim().max(40, "The voucher number is too long.").nullish(),
  notes: z.string().trim().max(300).optional(),
  substitution_reason: z.string().trim().max(300).optional(),
  /** The office may enter a fill for a driver. */
  driver_id: z.number().int().positive().optional(),
  /** Each photo as base64. A driver sends all four; the office may leave them out. */
  photos: z.object({ METER: z.string(), PUMP_ZERO: z.string(), PUMP_FULL: z.string(), BILL: z.string() }).partial().default({}),
});

/** The photos sent, checked and ready to store, or what is wrong with them. */
function readPhotos(sent: Partial<Record<PhotoKind, string>>, needAll: boolean) {
  const photos: { kind: PhotoKind; data: Buffer; mime: string }[] = [];
  for (const kind of PHOTO_KINDS) {
    const text = sent[kind];
    if (!text) {
      if (needAll) return { problem: `Take a photo of ${PHOTO_LABEL[kind]}.` };
      continue;
    }
    const data = Buffer.from(text, "base64");
    if (data.length > MAX_PHOTO_BYTES) return { problem: `The photo of ${PHOTO_LABEL[kind]} is over 2 MB. Take it again.` };
    const mime = detectFileType(data);
    if (!mime || mime === "application/pdf" || mime === "image/heic") return { problem: `Take the photo of ${PHOTO_LABEL[kind]} again: only JPG, PNG and WEBP photos can be used.` };
    photos.push({ kind, data, mime });
  }
  return { photos };
}

const dropFiles = (keys: (string | null)[]) =>
  Promise.all(keys.map((k) => k && objectStore?.remove(k).catch((err) => console.error("[fuel] photo not removed:", err?.message ?? err))));

/** POST /api/fuel — a driver (or the office) enters a fill. */
export const createFuelFill = async (req: Request, res: Response) => {
  const stored: string[] = [];
  try {
    const parsed = fillSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Check the fill details." });
    const d = parsed.data;
    const user = req.user!;
    const driver = isDriverOnly(user);

    const today = todayIst();
    if (d.filled_on > today) return res.status(400).json({ message: "The fill date cannot be in the future." });
    if (driver) {
      const oldest = new Date(Date.parse(today) - DRIVER_BACKDATE_DAYS * 86_400_000).toISOString().slice(0, 10);
      if (d.filled_on < oldest) return res.status(400).json({ message: `Fills older than ${DRIVER_BACKDATE_DAYS} days are entered by the office.` });
    }

    const vehicle = await prisma.vehicle.findUnique({ where: { id: d.vehicle_id }, select: { id: true, reg_no: true, is_active: true } });
    if (!vehicle || !vehicle.is_active) return res.status(404).json({ message: "That vehicle is not in the list." });

    const worker = driver ? user.id : d.driver_id;
    const preferred = worker ? await driverVehicles(worker, d.filled_on) : null;
    const substitute = preferred && preferred.size > 0 && !preferred.has(d.vehicle_id);
    if (substitute && !d.substitution_reason) return res.status(400).json({ message: "Give a reason for using a different vehicle." });
    const lastFill = (db: Pick<typeof prisma, "fuelFill">) =>
      db.fuelFill.findFirst({ where: { vehicle_id: d.vehicle_id }, orderBy: { odometer_km: "desc" }, select: { odometer_km: true } });
    const last = await lastFill(prisma);
    if (last && d.odometer_km <= last.odometer_km) {
      return res.status(400).json({
        message: `The last fill of ${vehicle.reg_no} was at ${last.odometer_km.toLocaleString("en-IN")} km. Enter the reading on the meter now, above that.`,
      });
    }
    if (last && d.odometer_km - last.odometer_km > MAX_JUMP_KM) {
      return res.status(400).json({
        message: `That is ${(d.odometer_km - last.odometer_km).toLocaleString("en-IN")} km since the last fill of ${vehicle.reg_no}. Check the reading; if it is right, ask the office to enter it.`,
      });
    }

    const read = readPhotos(d.photos, driver);
    if (!read.photos) return res.status(400).json({ message: read.problem });
    const photos: { kind: string; mime: string; size_bytes: number; storage: string; storage_key?: string; data?: Buffer }[] = [];
    for (const p of read.photos) {
      const row = { kind: p.kind, mime: p.mime, size_bytes: p.data.length };
      if (!objectStore) {
        photos.push({ ...row, storage: "db", data: p.data });
        continue;
      }
      const key = `fuel/${d.vehicle_id}/${randomUUID()}`;
      await objectStore.put(key, p.data, p.mime);
      stored.push(key);
      photos.push({ ...row, storage: "r2", storage_key: key });
    }

    const fill = await prisma.$transaction(async (tx) => {
      // One at a time per vehicle, so a double tap cannot save the same fill twice.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7241, ${d.vehicle_id}::int)`;
      if ((await lastFill(tx))?.odometer_km !== last?.odometer_km) return null;
      return tx.fuelFill.create({
        data: {
          vehicle_id: d.vehicle_id,
          driver_id: driver ? user.id : (d.driver_id ?? null),
          filled_on: new Date(`${d.filled_on}T00:00:00.000Z`),
          odometer_km: d.odometer_km,
          litres: d.litres,
          amount: d.amount,
          full_tank: d.full_tank,
          bill_no: d.bill_no || null,
          voucher_no: d.voucher_no || null,
          notes: d.notes || null,
          substitution_reason: substitute ? d.substitution_reason : null,
          created_by: user.id,
          photos: { create: photos },
        },
        select: { id: true, vehicle_id: true },
      });
    });
    if (!fill) {
      await dropFiles(stored);
      return res.status(409).json({ message: `Another fill of ${vehicle.reg_no} was just saved. Check your fills before entering it again.` });
    }
    // Kept from here on, whatever happens below.
    stored.length = 0;

    // The mileage this fill gives, for the driver's toast.
    const fills = await prisma.fuelFill.findMany({
      where: { vehicle_id: d.vehicle_id },
      select: { id: true, odometer_km: true, litres: true, full_tank: true },
    });
    const m = vehicleMileage(fills.map((f) => ({ ...f, litres: num(f.litres) })));
    const row = m.rows.find((r) => r.id === fill.id);
    if (row?.low) {
      const who = driver ? user.name : d.driver_id ? (await prisma.user.findUnique({ where: { id: d.driver_id }, select: { name: true } }))?.name : null;
      await notifyRole(
        "ADMIN",
        `Low mileage: ${vehicle.reg_no}`,
        `${row.kmpl} km per litre, below the limit of ${MIN_KMPL}. ${row.km!.toLocaleString("en-IN")} km on ${row.litres} litres${who ? `, driver ${who}` : ""}.`,
        "warning",
        null,
        `fuel/${fill.id}/${d.filled_on.slice(0, 7)}`,
      ).catch((err) => console.error("[fuel] notify:", err));
    }
    return res.status(201).json({ id: fill.id, km: row?.km ?? null, kmpl: row?.kmpl ?? null, low: row?.low ?? false, min_kmpl: MIN_KMPL, average_kmpl: m.average });
  } catch (err) {
    await dropFiles(stored);
    console.error("createFuelFill", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/fuel/:id/photo/:kind — a driver's own fill; the office any, less the amounts for the Production Manager. */
export const fuelPhoto = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const kind = String(req.params.kind).toUpperCase();
    const user = req.user!;
    const photo =
      Number.isInteger(id) && !(hidesCosts(user) && COST_PHOTOS.includes(kind))
        ? await prisma.fuelFillPhoto.findFirst({ where: { fill_id: id, kind, ...(isDriverOnly(user) ? { fill: { driver_id: user.id } } : {}) } })
        : null;
    const data = photo?.data ? Buffer.from(photo.data) : photo?.storage_key ? await objectStore?.get(photo.storage_key) : null;
    if (!photo || !data) return res.status(404).json({ message: "Photo not found." });
    res.setHeader("Content-Type", photo.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    console.error("fuelPhoto", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** DELETE /api/fuel/:id — a driver takes back their own entry on the day; the office any. */
export const deleteFuelFill = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid request." });
    const user = req.user!;
    const fill = await prisma.fuelFill.findUnique({ where: { id }, select: { driver_id: true, created_at: true, photos: { select: { storage_key: true } } } });
    if (!fill) return res.status(404).json({ message: "That fill was not found." });
    if (isDriverOnly(user) && (fill.driver_id !== user.id || Date.now() - fill.created_at.getTime() >= 86_400_000)) {
      return res.status(403).json({ message: "Only the office can remove a fill after a day." });
    }
    await prisma.fuelFill.delete({ where: { id } });
    await dropFiles(fill.photos.map((p) => p.storage_key));
    return res.json({ ok: true });
  } catch (err) {
    console.error("deleteFuelFill", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
