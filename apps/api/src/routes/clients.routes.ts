import { Router } from "express";
import { clientOwners, clientShortNames, myClients, searchClients, setClientArchived } from "../controllers/clients.controller";
import { authenticate, authorize, denyReadOnlyMutations } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";
import { FIELD_ROLES, OMS_ROLES } from "../utils/roles";

const router = Router();
router.use(authenticate);
// Every staff role: field jobs, machines and recce show the client's short name too. Never a
// client's own login, which must not see other clients' names.
router.get(
  "/short-names",
  authorize(...OMS_ROLES, ...FIELD_ROLES, "COST_CONTROL_MANAGER", "OPERATIONS_HEAD", "DESIGNER", "TELECALLER", "PETTY_CASH_EXECUTIVE", "INVENTORY_EXECUTIVE"),
  cacheResponse(5 * 60_000, "role"),
  clientShortNames,
);
router.use(authorize(...OMS_ROLES));
router.use(denyReadOnlyMutations);
// Per person: a CSM's list holds only the clients they may open orders for.
router.get("/", cacheResponse(5 * 60_000, "user"), searchClients);
router.get("/owners", clientOwners);
router.get("/mine", authorize("CSM"), myClients);
router.put("/:id/archived", authorize("CSM"), setClientArchived);

export default router;
