import { Router } from "express";
import {
  approveCard,
  approveRateBatch,
  approveRateCard,
  createRateCard,
  deleteRateCard,
  exportRateCards,
  importRateCards,
  listRateCardClients,
  listLiveChanges,
  listRateCards,
  listStandards,
  listWaitingCards,
  lookupRates,
  rateCardCount,
  rateCardLineItems,
  rateCardTemplate,
  rejectCard,
  rejectRateBatch,
  rejectRateCard,
  undoChange,
  updateRateCard,
} from "../controllers/rate-cards.controller";
import { decideLowRates, listLowRates } from "../controllers/low-rate.controller";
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
router.get("/waiting", authorize("ADMIN", "CSM"), listWaitingCards);
router.get("/standards", authorize("ADMIN", "CSM"), listStandards);
router.get("/line-items", authorize("ADMIN", "CSM"), rateCardLineItems);
router.get("/lookup", authorize("ADMIN", "CSM"), lookupRates);
router.get("/export", authorize("ADMIN", "CSM"), exportRateCards);
router.get("/template", authorize("ADMIN", "CSM"), rateCardTemplate);
router.post(
  "/import",
  authorize("ADMIN", "CSM"),
  rawUpload(5 * 1024 * 1024, "5 MB"),
  importRateCards,
);
router.post("/", authorize("ADMIN", "CSM"), createRateCard);

// Approving and editing are the admin's.
router.use(authorize("ADMIN"));
router.get("/count", cacheResponse(30_000, "role"), rateCardCount);
// One approval per client card; CSMs' later changes are live and can be undone (2026-12-20).
router.get("/changes", listLiveChanges);
// Orders made with a rate below the standard (2026-12-28).
router.get("/low-rates", listLowRates);
router.post("/low-rates/:id/approve", decideLowRates(true));
router.post("/low-rates/:id/reject", decideLowRates(false));
router.post("/clients/:clientId/approve", approveCard);
router.post("/clients/:clientId/reject", rejectCard);
router.post("/:id/undo", undoChange);
router.post("/batches/:batch/approve", approveRateBatch);
router.post("/batches/:batch/reject", rejectRateBatch);
router.patch("/:id", updateRateCard);
router.delete("/:id", deleteRateCard);
router.post("/:id/approve", approveRateCard);
router.post("/:id/reject", rejectRateCard);

export default router;
