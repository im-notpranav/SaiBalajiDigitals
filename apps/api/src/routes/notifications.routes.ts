import { Router } from "express";
import {
  deletePushSubscription,
  getMyNotifications,
  getPushKey,
  markAllAsRead,
  markOneAsRead,
  markSeenAsRead,
  sendTestAlert,
  savePushSubscription,
} from "../controllers/notifications.controller";
import { authenticate } from "../middlewares/auth.middleware";
import { openLine } from "../services/live.service";

const router = Router();

// Every route here is the user's own inbox, so the Operation Manager's read-only rule
// (which guards business records) does not apply.
router.use(authenticate);

router.get("/", getMyNotifications);
// Stays open: tells the page the moment there is something new.
router.get("/live", openLine);
router.put("/read-all", markAllAsRead);
router.put("/read", markSeenAsRead);
router.put("/:id/read", markOneAsRead);

// Push alerts on this device (phone app, home-screen icon, browser).
router.get("/push/key", getPushKey);
router.post("/push/subscribe", savePushSubscription);
router.post("/push/unsubscribe", deletePushSubscription);
router.post("/push/test", sendTestAlert);

export default router;
