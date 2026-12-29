import { Router } from "express";
import { myRequests } from "../controllers/my-requests.controller";
import { authenticate } from "../middlewares/auth.middleware";

/** What the signed-in person asked for. A client's login is refused by `authenticate` already. */
const router = Router();
router.get("/", authenticate, myRequests);

export default router;
