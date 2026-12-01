import { Router } from "express";
import { searchClients } from "../controllers/clients.controller";
import { authenticate, authorize, denyReadOnlyMutations } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";
import { OMS_ROLES } from "../utils/roles";

const router = Router();
router.use(authenticate);
router.use(authorize(...OMS_ROLES));
router.use(denyReadOnlyMutations);
router.get("/", cacheResponse(5 * 60_000, "role"), searchClients);

export default router;
