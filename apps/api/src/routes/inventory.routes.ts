import { Router } from "express";
import * as stock from "../controllers/inventory.controller";
import * as bills from "../controllers/purchases.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { PAPER_MAX, PAPER_MAX_LABEL } from "../utils/bill-files";
import { BOOK_VIEWERS } from "../utils/roles";

/**
 * Stock and purchases (owner, 2027-01-02). The Inventory Executive and the Admin enter them; Cost
 * Control and the Accountant look. What was given to one order is for the Inventory Executive and
 * the Admin only, and never for its CSM.
 */
const router = Router();
router.use(authenticate);

const keep = authorize("INVENTORY_EXECUTIVE", "ADMIN");
const see = authorize("INVENTORY_EXECUTIVE", ...BOOK_VIEWERS);

router.get("/items", see, stock.listItems);
router.post("/items", keep, stock.addItem);
router.put("/items/:id", keep, stock.editItem);
router.get("/moves", see, stock.listMoves);
router.post("/in", keep, stock.addIn);
router.post("/out", keep, stock.addOut);
router.post("/return", keep, stock.addReturn);
router.post("/count", keep, stock.addCount);
router.get("/going-out", keep, stock.goingOut);
router.get("/orders", keep, stock.findOrders);
router.get("/orders/:id/material", keep, stock.orderMaterial);

router.get("/suppliers", see, bills.listSuppliers);
router.post("/suppliers", keep, bills.addSupplier);
router.put("/suppliers/:id", keep, bills.editSupplier);

router.get("/purchases", see, bills.listPurchases);
router.get("/purchases/export", see, bills.exportPurchases);
router.get("/purchases/options", see, bills.purchaseOptions);
router.get("/purchases/payments", keep, bills.purchasePayments);
router.post("/purchases", keep, bills.addPurchase);
router.get("/purchases/:id", see, bills.getPurchase);
router.put("/purchases/:id", keep, bills.editPurchase);
router.delete("/purchases/:id", keep, bills.deletePurchase);
router.put("/purchases/:id/pay", keep, bills.payPurchase);
router.delete("/purchases/:id/pay", keep, bills.unpayPurchase);
router.put("/purchases/:id/gst", keep, bills.gstPurchase);
router.post("/purchases/:id/files", keep, rawUpload(PAPER_MAX, PAPER_MAX_LABEL), bills.addPurchaseFile);
router.get("/purchases/:id/files/:fileId", see, bills.getPurchaseFile);
router.delete("/purchases/:id/files/:fileId", keep, bills.removePurchaseFile);

export default router;
