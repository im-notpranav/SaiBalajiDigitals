import { Router } from "express";
import { getQr, qrImage, saveQr } from "../controllers/pay-qr.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { MAX_QR_BYTES, MAX_QR_LABEL } from "../utils/pay-qr";
import { PAYMENT_ROLES } from "../utils/payment-workflow";
import { FIELD_ROLES } from "../utils/roles";

/** The UPI QR field staff are paid on (owner, 2026-12-30): theirs to replace, or an Admin's. */
const router = Router();

router.use(authenticate);
router.use(authorize(...PAYMENT_ROLES));

router.get("/me", authorize(...FIELD_ROLES), getQr);
router.post("/me", authorize(...FIELD_ROLES), rawUpload(MAX_QR_BYTES, MAX_QR_LABEL), saveQr);
router.get("/user/:userId", authorize("ADMIN"), getQr);
router.post("/user/:userId", authorize("ADMIN"), rawUpload(MAX_QR_BYTES, MAX_QR_LABEL), saveQr);
router.get("/:id/image", qrImage);

export default router;
