import { Router } from "express";
import rateLimit from "express-rate-limit";
import { dayRoute, liveTeam, pairPhone, savePoints, trackPeople } from "../controllers/tracking.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { hashSecret } from "../services/tracking";
import { NODE_ENV } from "../utils/config";
import { clientIpKey } from "../utils/rate-limit";

/**
 * The Android app's own two calls, answered by token, not by sign-in. app.ts mounts this ahead of
 * the reply cache: a phone's points change no page, and clearing the cache for them all day would
 * make every dashboard slow. So it carries its own limits.
 */
export const phoneRouter = Router();
const limit = (max: number, keyGenerator: (req: import("express").Request) => string) =>
  rateLimit({ windowMs: 60_000, max, standardHeaders: true, legacyHeaders: false, keyGenerator, skip: () => NODE_ENV === "test", message: { message: "Too many requests." } });

// Phones of one mobile network share an address, so the address limit is generous.
phoneRouter.use(limit(600, clientIpKey));
phoneRouter.post("/pair", limit(60, clientIpKey), pairPhone);
phoneRouter.post("/points", limit(30, (req) => hashSecret(req.get("authorization") ?? clientIpKey(req))), savePoints);

/** The map. The Operations Head reads as the Admin (auth.middleware); a CSM gets their own jobs' people. */
const router = Router();
router.use(authenticate, authorize("COST_CONTROL_MANAGER", "ADMIN", "OPERATION_MANAGER", "CSM"));
router.get("/live", liveTeam);
router.get("/people", trackPeople);
router.get("/route", dayRoute);

export default router;
