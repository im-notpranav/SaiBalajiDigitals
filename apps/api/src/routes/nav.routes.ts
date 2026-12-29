import { Router } from "express";
import { getNav, recordUse, saveNav } from "../controllers/nav.controller";
import { authenticate } from "../middlewares/auth.middleware";

/** Each person's own menu, client logins included. */
const router = Router();
router.use(authenticate);

router.get("/", getNav);
router.put("/", saveNav);
router.post("/use", recordUse);

export default router;
