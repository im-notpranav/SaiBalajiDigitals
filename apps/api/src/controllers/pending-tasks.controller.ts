import type { Request, Response } from "express";
import { countTasks, hasTasks, listTasks } from "../services/pending-tasks";

/** GET /api/pending-tasks: what waits on this person, by kind, the oldest first. */
export const pendingTasks = async (req: Request, res: Response) => {
  try {
    const groups = hasTasks(req.user!) ? await listTasks(req.user!) : [];
    return res.json({ groups, total: groups.reduce((sum, g) => sum + g.count, 0) });
  } catch (err) {
    console.error("pendingTasks", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/pending-tasks/count, for the menu. */
export const pendingCount = async (req: Request, res: Response) => {
  try {
    return res.json({ count: hasTasks(req.user!) ? await countTasks(req.user!) : 0 });
  } catch (err) {
    console.error("pendingCount", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
