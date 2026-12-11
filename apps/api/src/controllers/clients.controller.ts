import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { clientsOpenTo, ownersOf } from "../utils/client-owner";

/** How many names a pick-list shows at a time. Typing narrows it. */
const PICK_LIMIT = 50;

/**
 * GET /api/clients?q= — the client pick-list on orders. Only the admin adds clients (Master
 * Library), so archived ones are left out and the list runs A to Z. A CSM sees only the
 * clients they may open orders for: their own, those they back up, and clients with no CSM.
 */
export const searchClients = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || "").trim().slice(0, 100);
    const user = req.user!;
    const clients = await prisma.client.findMany({
      where: {
        is_active: true,
        ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}),
        ...(user.role === "CSM" ? clientsOpenTo(user.id) : {}),
      },
      orderBy: { name: "asc" },
      select: { name: true },
      take: PICK_LIMIT,
    });
    return res.status(200).json({ clients: clients.map((c) => c.name) });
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
