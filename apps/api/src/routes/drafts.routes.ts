import { Router } from "express";
import { cancelDraft, changeDraft, createDraftNow, createDrafts, getDraft, listDrafts } from "../controllers/drafts.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Uploads kept as drafts while a name waits for the admin (2026-12-22). */
const router = Router();

router.use(authenticate);
router.use(authorize("CSM", "ADMIN"));

router.get("/", listDrafts);
router.post("/", createDrafts);
router.get("/:id", getDraft);
router.patch("/:id", changeDraft);
router.post("/:id/create", createDraftNow);
router.delete("/:id", cancelDraft);

export default router;
