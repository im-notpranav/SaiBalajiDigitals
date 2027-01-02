import express, { Router } from "express";
import {
  addWork,
  closeRecce,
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
  reopenRecce,
  shareLink,
  submitRecce,
  updateRecce,
  updateRecceSettings,
  updateWork,
  uploadPhoto,
  assignTasks,
  cancelTask,
  changeTask,
  clientStores,
  previewTasks,
  taskOptions,
  tasksTemplateFile,
} from "../controllers/recce.controller";
import {
  askInstall,
  cancelInstall,
  installPeople,
  listInstalls,
  redoWork,
  uploadAfterPhoto,
} from "../controllers/recce-install.controller";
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
// A Helper works exactly as a Paster, recces included (owner, 2026-12-20).
const FIELD = ["PASTER", "HELPER"] as const;

router.use(authenticate);
router.use(authorize(...FIELD, "ADMIN", "CSM"));

// Fixed paths first, so they are not taken for a recce id.
router.get("/options", authorize(...FIELD), recceOptions);
router.get("/address", authorize(...FIELD), recceAddress);
router.get("/places", authorize(...FIELD), recceAddressSearch);
router.get("/places/:placeId", authorize(...FIELD), recceAddressPick);
router.get("/settings", authorize("ADMIN"), getRecceSettings);
router.put("/settings", authorize("ADMIN"), updateRecceSettings);
// Up to 100 ids; the default 1 MB JSON limit is plenty.
router.post("/export/pdf", authorize("ADMIN", "CSM"), express.json(), exportPdf);
router.post("/export/pptx", authorize("ADMIN", "CSM"), express.json(), exportPptx);
router.post("/export/xlsx", authorize("ADMIN", "CSM"), express.json(), exportXlsx);

router.get("/tasks-template", authorize("ADMIN", "CSM"), tasksTemplateFile);
router.get("/task-options", authorize("ADMIN", "CSM"), taskOptions);
router.post("/tasks/preview", authorize("ADMIN", "CSM"), rawUpload(5 * 1024 * 1024, "5 MB"), previewTasks);
router.post("/tasks/assign", authorize("ADMIN", "CSM"), express.json(), assignTasks);
router.get("/tasks/stores", authorize("ADMIN", "CSM"), clientStores);
// One given out and not submitted yet: correct it, give it to someone else, or cancel it (2026-12-27).
router.put("/tasks/:id", authorize("ADMIN", "CSM"), express.json(), changeTask);
router.delete("/tasks/:id", authorize("ADMIN", "CSM"), cancelTask);
// Installations (owner, 2026-12-27): asked for on a submitted recce by its CSM or the Admin, done
// by the Pasters or Helpers picked, who send an after photo for each measurement.
router.get("/installs", listInstalls);
router.get("/install-people", authorize("ADMIN", "CSM"), installPeople);
router.put("/:id/install", authorize("ADMIN", "CSM"), express.json(), askInstall);
router.delete("/:id/install", authorize("ADMIN", "CSM"), cancelInstall);
router.put("/:id/works/:workId/after", authorize(...FIELD), rawUpload(MAX_PHOTO_BYTES, MAX_PHOTO_LABEL), uploadAfterPhoto);
router.post("/:id/works/:workId/redo", authorize("ADMIN", "CSM"), express.json(), redoWork);
router.get("/", listRecces);
router.post("/", authorize(...FIELD), createRecce);
router.get("/:id", getRecce);
router.put("/:id", authorize(...FIELD), updateRecce);
router.delete("/:id", authorize(...FIELD, "ADMIN"), removeRecce);
router.post("/:id/works", authorize(...FIELD), addWork);
router.put("/:id/works/:workId", authorize(...FIELD), updateWork);
router.delete("/:id/works/:workId", authorize(...FIELD), removeWork);
router.put("/:id/photos/:slot", authorize(...FIELD), rawUpload(MAX_PHOTO_BYTES, MAX_PHOTO_LABEL), uploadPhoto);
router.get("/:id/photos/:shotId", getPhoto);
router.post("/:id/submit", authorize(...FIELD), submitRecce);
router.put("/:id/order", authorize("ADMIN", "CSM"), linkOrder);
// No order will come from it (owner, 2027-01-02): its CSM or the Admin closes it, and can open it again.
router.post("/:id/close", authorize("ADMIN", "CSM"), express.json(), closeRecce);
router.post("/:id/reopen", authorize("ADMIN", "CSM"), reopenRecce);
router.get("/:id/files/:kind", downloadFile);
router.post("/:id/share-link/:kind", shareLink);

export default router;
