import { Router } from "express";
import {
  clientRates,
  createQuotation,
  deleteQuotation,
  getQuotation,
  getQuotationText,
  importLines,
  linesTemplateFile,
  listQuotations,
  markConverted,
  quotationOptions,
  quotationPdf,
  quotationXlsx,
  recceLines,
  setStatus,
  updateQuotation,
  updateQuotationText,
} from "../controllers/quotations.controller";
import { emailQuotation, quotationEmailDraft } from "../controllers/client-emails.controller";
import { emailLimiter } from "../utils/email-limit";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

/**
 * Quotations / estimations (owner, 2026-12-14). The Admin and CSMs make them; the Operations
 * Head reads them as the Admin and is refused every change by auth.middleware.ts. Who sees
 * which quotation is decided in utils/quotation.ts (quotationScope).
 */
const router = Router();

router.use(authenticate);
router.use(authorize("ADMIN", "CSM"));

router.get("/", listQuotations);
router.get("/options", quotationOptions);
router.get("/rates", clientRates);
router.get("/recce-lines", recceLines);
router.get("/lines-template", linesTemplateFile);
router.post("/import-lines", rawUpload(5 * 1024 * 1024, "5 MB"), importLines);
router.get("/settings/text", getQuotationText);
router.put("/settings/text", authorize("ADMIN"), updateQuotationText);
router.post("/", createQuotation);
router.get("/:id", getQuotation);
router.put("/:id", updateQuotation);
router.delete("/:id", deleteQuotation);
router.put("/:id/status", setStatus);
router.post("/:id/converted", markConverted);
router.get("/:id/pdf", quotationPdf);
// To the client, from the send screen (2026-12-30).
router.get("/:id/email", quotationEmailDraft);
router.post("/:id/email", emailLimiter, emailQuotation);
router.get("/:id/xlsx", quotationXlsx);

export default router;
