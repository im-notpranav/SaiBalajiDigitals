import { Router } from "express";
import { copyOverheads, costTemplate, listCosts, listOverheads, previewCosts, removeCost, removeLineCost, removeOverhead, saveCosts, saveOverhead, setCost, setLineCost } from "../controllers/production-costs.controller";
import { authenticate, requireSuperAdmin } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";

/** Production costs and fixed monthly costs, for Profit & Loss: the Super Admin's alone (owner, 2026-12-28). */
const router = Router();

router.use(authenticate, requireSuperAdmin);
router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

router.get("/overheads", listOverheads);
router.post("/overheads", saveOverhead);
router.post("/overheads/copy", copyOverheads);
router.put("/overheads/:id", saveOverhead);
router.delete("/overheads/:id", removeOverhead);

router.get("/template", costTemplate);
router.post("/preview", rawUpload(5 * 1024 * 1024, "5 MB"), previewCosts);
router.post("/rows", saveCosts);
router.put("/lines/:itemId", setLineCost);
router.delete("/lines/:itemId", removeLineCost);
router.get("/", listCosts);
router.put("/:mediaId", setCost);
router.delete("/rates/:id", removeCost);

export default router;
