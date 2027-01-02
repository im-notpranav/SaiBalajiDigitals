import type { Request, Response } from "express";
import { z } from "zod";
import { serializeDecimals } from "../utils/serialize";
import { returnFailed, sendsBack } from "../services/approval-returns";
import { decidedLowRates, settleLowRates, waitingLowRates } from "../services/low-rate";

/** Orders with a rate below the standard, waiting for approval (owner, 2026-12-28). */

/** GET /api/rate-cards/low-rates */
export const listLowRates = async (_req: Request, res: Response) => {
  try {
    return res.json(serializeDecimals({ orders: await waitingLowRates(), decided: await decidedLowRates() }));
  } catch (err) {
    console.error("listLowRates", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const schema = z.object({
  /** Lines whose rate changes. A line left out keeps its typed rate when approving. */
  rates: z
    .array(z.object({ id: z.number().int().positive(), rate: z.number().positive("A rate must be more than zero.").max(99_999_999).transform((n) => Math.round(n * 100) / 100) }))
    .max(2000)
    .optional(),
  note: z.string().trim().max(500).optional().nullable(),
});

/**
 * POST /api/rate-cards/low-rates/:id/approve {rates?, note?}: each line keeps its rate, or takes
 * the one given. POST .../reject {note, send_back?}: every waiting line takes the standard rate.
 */
export const decideLowRates = (approve: boolean) => async (req: Request, res: Response) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId)) return res.status(400).json({ message: "Pick the order." });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const { note } = parsed.data;
    if (!approve && (note?.length ?? 0) < 3) return res.status(400).json({ message: "Say why the rate is rejected." });
    const rates = new Map((parsed.data.rates ?? []).map((r) => [r.id, r.rate]));
    const done = await settleLowRates(orderId, req.user!, (l) => (approve ? (rates.get(l.id) ?? l.rate) : l.standard), note, !approve && sendsBack(req));
    if (!done) return res.status(409).json({ message: "Nothing waits on this order any more. Someone may have decided it already." });
    return res.json(done);
  } catch (err) {
    if (returnFailed(res, err)) return;
    console.error("decideLowRates", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
