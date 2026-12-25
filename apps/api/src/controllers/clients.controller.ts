import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { clientsOpenTo, ownersOf } from "../utils/client-owner";
import { shortNameMap } from "../utils/client-short-names";

/** How many names a pick-list shows at a time. Typing narrows it. */
const PICK_LIMIT = 500;

/**
 * GET /api/clients?q= — the client pick-list on orders. Only the admin adds clients (Master
 * Library), so archived ones are left out and the list runs A to Z by the name shown. A CSM sees only the
 * clients they may open orders for: their own, those they back up, and clients with no CSM.
 * Typing matches the full name, the short name or the code ("Samsung" finds "Cheil India Pvt
 * Ltd"); the order always takes the full name. `options` carries each short name beside it.
 */
export const searchClients = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || "").trim().slice(0, 100);
    const user = req.user!;
    const has = { contains: q, mode: "insensitive" as const };
    const found = await prisma.client.findMany({
      where: {
        is_active: true,
        AND: [
          ...(q ? [{ OR: [{ name: has }, { short_name: has }, { code: has }] }] : []),
          ...(user.role === "CSM" ? [clientsOpenTo(user.id, req.query.standard === "1")] : []),
        ],
      },
      select: { name: true, short_name: true },
    });
    // By the name the list shows, which is the short one: sorted here, before the cut.
    const label = (c: { name: string; short_name: string | null }) => c.short_name?.trim() || c.name;
    const clients = found.sort((a, b) => label(a).localeCompare(label(b), "en", { sensitivity: "base", numeric: true })).slice(0, PICK_LIMIT);
    return res.status(200).json({
      clients: clients.map((c) => c.name),
      options: clients.map((c) => ({ name: c.name, short_name: c.short_name })),
    });
  } catch (error) {
    console.error("Error searching clients:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/clients/owners?name= — the client's CSM and backup CSM, or nulls for an open client. */
export const clientOwners = async (req: Request, res: Response) => {
  try {
    const name = String(req.query.name || "").trim().slice(0, 200);
    if (!name) return res.status(400).json({ message: "Pick a client." });
    const owners = await ownersOf(prisma, name);
    if (!owners) return res.status(404).json({ message: "That client is not in the Master Library." });
    return res.status(200).json(owners);
  } catch (error) {
    console.error("Error reading client owners:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/clients/short-names — every client's full name and short name, archived ones too,
 * so old orders still show their short name. Every list shows the short name (owner,
 * 2026-12-22); bills and quotation documents keep the full name. Names only: no contacts, GSTIN or CSM.
 */
export const clientShortNames = async (_req: Request, res: Response) => {
  try {
    return res.status(200).json({ names: await shortNameMap() });
  } catch (error) {
    console.error("Error reading client short names:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
