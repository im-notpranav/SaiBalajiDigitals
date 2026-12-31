import { Router } from "express";
import {
  applyMasterImport,
  approveNameRequest,
  confirmLocations,
  createMasterEntry,
  linkClientCsms,
  createNameRequest,
  deleteClientEntry,
  deleteMediaEntry,
  listDuplicates,
  listEntries,
  listNameRequests,
  markNotSame,
  masterExport,
  masterTemplate,
  mediaUsage,
  mergeEntries,
  previewMasterImport,
  reassignMedia,
  rejectNameRequest,
  updateMasterEntry,
} from "../controllers/master-library.controller";
import { listCashCustomers, moveCashCustomer, updateCashCustomer } from "../controllers/cash-customers.controller";
import { authenticate, authorize, requireSuperAdmin } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

const router = Router();

router.use(authenticate);

// Asking for a missing name is open to the people who fill in orders and jobs. It changes no
// list, so the Operation Manager (view-only elsewhere) may ask too.
router.get("/requests", authorize("ADMIN", "CSM", "OPERATION_MANAGER"), listNameRequests);
router.post("/requests", authorize("ADMIN", "CSM", "OPERATION_MANAGER"), createNameRequest);

// Everything else is the Admin's: only the Admin keeps the official names.
router.use(authorize("ADMIN"));

router.post("/requests/:id/approve", approveNameRequest);
router.post("/requests/:id/reject", rejectNameRequest);
// Flagged locations confirmed many at a time from the Approvals inbox (2026-12-20).
router.post("/locations/confirm", confirmLocations);

router.get("/cash-customers", listCashCustomers);
// Any admin may change who a cash order is for, or its client, on the order itself; these do it for all the customer's orders.
router.patch("/cash-customers/:orderId", updateCashCustomer);
router.post("/cash-customers/:orderId/move", moveCashCustomer);
router.get("/duplicates", listDuplicates);
// Changing the lists themselves is the super admin's (NMG); other admins approve requests and look.
router.post("/duplicates/not-same", requireSuperAdmin, markNotSame);
router.post("/merge", requireSuperAdmin, mergeEntries);

// Link every client still without a CSM to one, by the CSM name from the client sheet.
router.post("/clients/link-csms", requireSuperAdmin, linkClientCsms);
router.get("/template", masterTemplate);
router.get("/export", masterExport);
// The .xlsx arrives as the raw request body; the same file is sent to preview, then to apply.
router.post("/import/preview", requireSuperAdmin, rawUpload(5 * 1024 * 1024, "5 MB"), previewMasterImport);
router.post("/import", requireSuperAdmin, rawUpload(5 * 1024 * 1024, "5 MB"), applyMasterImport);

router.get("/:kind(clients|media|locations)", listEntries);
router.post("/:kind(clients|media|locations)", requireSuperAdmin, createMasterEntry);
router.patch("/:kind(clients|media|locations)/:id", requireSuperAdmin, updateMasterEntry);
router.get("/media/:id/usage", mediaUsage);
router.post("/media/:id/reassign", requireSuperAdmin, reassignMedia);
router.delete("/media/:id", requireSuperAdmin, deleteMediaEntry);
router.delete("/clients/:id", requireSuperAdmin, deleteClientEntry);

export default router;
