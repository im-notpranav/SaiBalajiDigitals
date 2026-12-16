import express, { Router } from "express";
import {
  addWork,
  createRecce,
  downloadFile,
  exportPdf,
  exportPptx,
  exportXlsx,
  getPhoto,
  getRecce,
  getRecceSettings,
  linkOrder,
  listRecces,
  recceAddress,
  recceAddressPick,
  recceAddressSearch,
  recceOptions,
  removeRecce,
  removeWork,
  shareLink,
  submitRecce,
  updateRecce,
  updateRecceSettings,
  updateWork,
  uploadPhoto,
  importTasks,
  tasksTemplateFile,
} from "../controllers/recce.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { MAX_PHOTO_BYTES, MAX_PHOTO_LABEL } from "../utils/recce";

/**
 * Recces (owner, 2026-12-12). Pasters create and submit their own (only pasters do recces);
 * the Admin and the client's CSM read them, link them to orders and export them. Who sees which
 * recce is decided per recce in utils/recce.ts (recceScope). The Operations Head reads as the
 * Admin and is refused every change by auth.middleware.ts.
 */
const router = Router();
const PASTER = "PASTER";

router.use(authenticate);
router.use(authorize(PASTER, "ADMIN", "CSM"));

// Fixed paths first, so they are not taken for a recce id.
router.get("/options", authorize(PASTER), recceOptions);
router.get("/address", authorize(PASTER), recceAddress);
router.get("/places", authorize(PASTER), recceAddressSearch);
router.get("/places/:placeId", authorize(PASTER), recceAddressPick);
router.get("/settings", authorize("ADMIN"), getRecceSettings);
router.put("/settings", authorize("ADMIN"), updateRecceSettings);
// Up to 100 ids; the default 1 MB JSON limit is plenty.
router.post("/export/pdf", authorize("ADMIN", "CSM"), express.json(), exportPdf);
router.post("/export/pptx", authorize("ADMIN", "CSM"), express.json(), exportPptx);
router.post("/export/xlsx", authorize("ADMIN", "CSM"), express.json(), exportXlsx);

router.get("/tasks-template", authorize("ADMIN", "CSM"), tasksTemplateFile);
router.post("/import-tasks", authorize("ADMIN", "CSM"), rawUpload(5 * 1024 * 1024, "5 MB"), importTasks);
router.get("/", listRecces);
router.post("/", authorize(PASTER), createRecce);
router.get("/:id", getRecce);
router.put("/:id", authorize(PASTER), updateRecce);
router.delete("/:id", authorize(PASTER, "ADMIN"), removeRecce);
router.post("/:id/works", authorize(PASTER), addWork);
router.put("/:id/works/:workId", authorize(PASTER), updateWork);
router.delete("/:id/works/:workId", authorize(PASTER), removeWork);
router.put("/:id/photos/:slot", authorize(PASTER), rawUpload(MAX_PHOTO_BYTES, MAX_PHOTO_LABEL), uploadPhoto);
router.get("/:id/photos/:shotId", getPhoto);
router.post("/:id/submit", authorize(PASTER), submitRecce);
router.put("/:id/order", authorize("ADMIN", "CSM"), linkOrder);
router.get("/:id/files/:kind", downloadFile);
router.post("/:id/share-link/:kind", shareLink);

export default router;
