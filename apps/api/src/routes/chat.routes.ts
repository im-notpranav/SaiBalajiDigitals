import { Router } from "express";
import rateLimit from "express-rate-limit";
import * as chat from "../controllers/chat.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { VOICE_MAX_BYTES } from "../services/chat";
import { NODE_ENV } from "../utils/config";
import { userOrIpKey } from "../utils/rate-limit";

/** Staff chat (owner, 2026-12-27). A client's login is refused by `authenticate` already. */
const router = Router();
router.use(authenticate);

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
router.post("/direct", chat.direct);

router.get("/groups", authorize("ADMIN"), chat.allGroups);
router.post("/groups", chat.createGroup);
router.post("/groups/:id/approve", authorize("ADMIN"), chat.approve);
router.post("/groups/:id/reject", authorize("ADMIN"), chat.reject);
router.put("/groups/:id", chat.updateGroup);
router.delete("/groups/:id", chat.deleteGroup);
router.put("/groups/:id/owner", chat.setOwner);
router.post("/groups/:id/members", chat.addMembers);
router.delete("/groups/:id/members/:userId", chat.removeMember);

export default router;
