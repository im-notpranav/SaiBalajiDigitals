import { Router } from "express";
import { searchRecords } from "../controllers/search.controller";
import { authenticate } from "../middlewares/auth.middleware";

/** Records for the menu's search box; the controller limits each role to its own. */
const router = Router();

router.get("/", authenticate, searchRecords);

export default router;
