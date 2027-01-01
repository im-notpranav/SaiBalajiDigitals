import { Router } from "express";
import { dropReturn, myReturns, sendAgain } from "../controllers/approval-returns.controller";
import { myRequests } from "../controllers/my-requests.controller";
import { authenticate } from "../middlewares/auth.middleware";

/** What the signed-in person asked for. A client's login is refused by `authenticate` already. */
const router = Router();
router.get("/", authenticate, myRequests);
// Sent back to them, to correct and send again (owner, 2027-01-01). Each is checked to be their own.
router.get("/returns", authenticate, myReturns);
router.post("/returns/:id/again", authenticate, sendAgain);
router.post("/returns/:id/drop", authenticate, dropReturn);

export default router;
