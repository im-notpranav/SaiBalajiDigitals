import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import * as chat from "../controllers/chat.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { VOICE_MAX_BYTES } from "../services/chat";
import { MAX_PHOTO_BYTES } from "../controllers/users.controller";
import { NODE_ENV } from "../utils/config";
import { userOrIpKey } from "../utils/rate-limit";

/**
 * Staff chat (owner, 2026-12-27), with clients in it since 2026-12-31. `authenticate` lets a
 * client's login reach only some of these; the ones marked staffOnly are refused here.
 */
const router = Router();
router.use(authenticate);

const staffOnly = (req: Request, res: Response, next: NextFunction) =>
  req.user!.role === "CLIENT" ? void res.status(403).json({ message: "Only our staff can do this." }) : next();

const sendLimit = rateLimit({
  windowMs: 60_000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  skip: () => NODE_ENV === "test",
  message: { message: "Too many messages at once. Wait a minute and try again." },
});

router.get("/people", chat.people);
router.get("/unread", chat.unread);
router.get("/rooms", chat.rooms);
router.get("/rooms/:id", chat.room);
router.get("/rooms/:id/messages", chat.messages);
router.post("/rooms/:id/messages", sendLimit, chat.send);
router.post("/rooms/:id/voice", sendLimit, rawUpload(VOICE_MAX_BYTES, "4 MB"), chat.sendVoice);
router.get("/rooms/:id/messages/:messageId/voice", chat.voice);
router.post("/rooms/:id/read", chat.read);
router.post("/rooms/:id/delivered", chat.reached);
router.post("/rooms/:id/mute", chat.mute);
router.post("/rooms/:id/pin", chat.pin);
router.get("/rooms/:id/search", chat.search);
router.get("/rooms/:id/messages/:messageId/info", chat.info);
router.post("/rooms/:id/messages/:messageId/edit", sendLimit, chat.edit);
router.post("/rooms/:id/messages/:messageId/delete", chat.removeMessage);
router.post("/rooms/:id/messages/:messageId/react", chat.react);
router.post("/rooms/:id/messages/:messageId/forward", staffOnly, sendLimit, chat.forward);
router.get("/orders/:no", chat.order);
router.post("/direct", chat.direct);

router.get("/groups", authorize("ADMIN"), chat.allGroups);
router.post("/groups", staffOnly, chat.createGroup);
router.post("/groups/:id/approve", authorize("ADMIN"), chat.approve);
router.post("/groups/:id/reject", authorize("ADMIN"), chat.reject);
router.put("/groups/:id", staffOnly, chat.updateGroup);
router.delete("/groups/:id", staffOnly, chat.deleteGroup);
router.put("/groups/:id/owner", staffOnly, chat.setOwner);
router.get("/groups/:id/photo", chat.groupPhoto);
router.post("/groups/:id/photo", staffOnly, rawUpload(MAX_PHOTO_BYTES, "512 KB"), chat.setGroupPhoto);
router.delete("/groups/:id/photo", staffOnly, chat.removeGroupPhoto);
router.post("/groups/:id/members", staffOnly, chat.addMembers);
router.delete("/groups/:id/members/:userId", chat.removeMember);

export default router;
