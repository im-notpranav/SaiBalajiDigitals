import { Router } from "express";
import * as petty from "../controllers/petty-cash.controller";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { rawUpload } from "../middlewares/raw-upload";
import { PAPER_MAX, PAPER_MAX_LABEL } from "../utils/bill-files";
import { BOOK_VIEWERS } from "../utils/roles";

/**
 * Petty cash (owner, 2027-01-02). The executive keeps their own box; the Admin, Cost Control and the
 * Accountant read every box, and the Admin may correct one.
 */
const router = Router();
router.use(authenticate);

const see = authorize("PETTY_CASH_EXECUTIVE", ...BOOK_VIEWERS);
const keep = authorize("PETTY_CASH_EXECUTIVE", "ADMIN");

router.get("/boxes", authorize(...BOOK_VIEWERS), petty.listBoxes);
router.get("/box", see, petty.getBox);
router.get("/book", see, petty.getBook);
router.get("/export", see, petty.exportBook);
router.get("/day", see, petty.getDay);
router.get("/options", keep, petty.getOptions);
router.get("/orders", keep, petty.findOrders);

router.post("/opening", keep, petty.addOpening);
router.post("/receipts", keep, petty.addReceipt);
router.put("/receipts/:id", keep, petty.editReceipt);
router.delete("/moves/:id", keep, petty.deleteMove);
router.post("/closes", keep, petty.closeDay);
router.put("/closes/:id", authorize("ADMIN"), petty.editClose);

router.post("/entries", keep, petty.addEntry);
router.get("/entries/:id", see, petty.getEntry);
router.put("/entries/:id", keep, petty.editEntry);
router.delete("/entries/:id", keep, petty.deleteEntry);
router.post("/entries/:id/settle", keep, petty.settleEntry);
router.post("/entries/:id/moves", keep, petty.addMove);
router.post("/entries/:id/files", keep, rawUpload(PAPER_MAX, PAPER_MAX_LABEL), petty.addFile);
router.get("/entries/:id/files/:fileId", see, petty.getFile);
router.delete("/entries/:id/files/:fileId", keep, petty.removeFile);

export default router;
