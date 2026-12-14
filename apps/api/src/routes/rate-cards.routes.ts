import { Router } from "express";
import {
  approveRateBatch,
  approveRateCard,
  createRateCard,
  deleteRateCard,
  exportRateCards,
  importRateCards,
  listRateCardClients,
  listRateCards,
  lookupRates,
  rateCardCount,
  rateCardTemplate,
  rejectRateBatch,
  rejectRateCard,
  updateRateCard,
} from "../controllers/rate-cards.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { cacheResponse } from "../utils/response-cache";
import { rawUpload } from "../middlewares/raw-upload";

const router = Router();

router.use(authenticate);

// CSMs see the rate cards of the clients they manage, price their order lines from them, ask
// for new rates and upload a new card (it waits for the admin). No Production Manager: rates
// are money (D2).
router.get("/", authorize("ADMIN", "CSM"), listRateCards);
router.get("/clients", authorize("ADMIN", "CSM"), listRateCardClients);
router.get("/lookup", authorize("ADMIN", "CSM"), lookupRates);
router.get("/export", authorize("ADMIN", "CSM"), exportRateCards);
router.get("/template", authorize("ADMIN", "CSM"), rateCardTemplate);
router.post("/import", authorize("ADMIN", "CSM"), rawUpload(5 * 1024 * 1024, "5 MB"), importRateCards);
router.post("/", authorize("ADMIN", "CSM"), createRateCard);

// Approving and editing are the admin's.
router.use(authorize("ADMIN"));
router.get("/count", cacheResponse(30_000, "role"), rateCardCount);
router.post("/batches/:batch/approve", approveRateBatch);
router.post("/batches/:batch/reject", rejectRateBatch);
router.patch("/:id", updateRateCard);
router.delete("/:id", deleteRateCard);
router.post("/:id/approve", approveRateCard);
router.post("/:id/reject", rejectRateCard);

export default router;
