import { Router } from "express";
import { pendingCount, pendingTasks } from "../controllers/pending-tasks.controller";
import { authenticate } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";

/** Every employee's own; the menu asks for the count each minute. */
const router = Router();
router.use(authenticate);

router.get("/", pendingTasks);
router.get("/count", cacheResponse(30_000, "user"), pendingCount);

export default router;
