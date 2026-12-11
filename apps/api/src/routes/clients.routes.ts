import { Router } from "express";
import { clientOwners, searchClients } from "../controllers/clients.controller";
import { authenticate, authorize, denyReadOnlyMutations } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";
import { OMS_ROLES } from "../utils/roles";

const router = Router();
router.use(authenticate);
router.use(authorize(...OMS_ROLES));
router.use(denyReadOnlyMutations);
// Per person: a CSM's list holds only the clients they may open orders for.
router.get("/", cacheResponse(5 * 60_000, "user"), searchClients);
router.get("/owners", clientOwners);

export default router;
