import { Router } from "express";
import { changeUploadFix, createUploadFix, deleteUploadFix, getUploadFix, listUploadFixes } from "../controllers/upload-fixes.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";

/** Uploaded sheets with rows still to correct (2026-12-25). */
const router = Router();

router.use(authenticate);
router.use(authorize("CSM", "ADMIN"));

router.get("/", listUploadFixes);
router.post("/", createUploadFix);
router.get("/:id", getUploadFix);
router.put("/:id", changeUploadFix);
router.delete("/:id", deleteUploadFix);

export default router;
