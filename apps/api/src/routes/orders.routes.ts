import { Router, raw, type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { userOrIpKey } from "../utils/rate-limit";
import {
  getOrders,
  getOrder,
  createOrder,
  updateOrder,
  updateOrderDetails,
  updateStore, updateLinePos,
  setStorePrinting,
  addStore,
  startOrder,
  deleteStore,
  removeTransport,
  deleteOrder,
  createInvoice,
  recordInvoicePayment,
  editInvoiceBilling,
  editInvoicePayment,
  closeOrder,
  exportOrders,
  forceCloseOrder,
  reopenClosedOrder,
  cancelOrderNow,
  farLocations,
  flagOrderItem,
  setItemLossRemark,
  requestItemAdjustment,
  createOrderAdjustment,
  decideOrderAdjustment,
  setItemsMachine,
  completeOrderItem,
  completeProduction,
  returnOrderItem,
  remindInvoiceDetails,
  markStoreInstalled,
  markStoresInstalled,
  markLineInstalled,
  rejectInstall,
  undoAutoInstall,
  getFollowUps,
  createFollowUp,
  emailExport,
  getRecentRecipients,
} from "../controllers/orders.controller";
import { requestCloseShort, setOrderValue } from "../controllers/billing.controller";
import { correctOrderPayment, getOrderPayments, moveOrderPayment, recordOrderPayment } from "../controllers/accounts.controller";
import { orderTemplate, previewBulkOrders, createBulkOrders } from "../controllers/import.controller";
import { setDesignPath } from "../controllers/design.controller";
import { getOrderNotes, addOrderNote } from "../controllers/order-notes.controller";
import { addOrderPhoto, addOrderUpdate, orderClientSide, orderPhoto, removeOrderPhoto, removeOrderUpdate, replyToFeedback, retakeOrderPhoto, showOrderPhotos, showReccePhotos } from "../controllers/order-client.controller";
import { rawUpload } from "../middlewares/raw-upload";
import { PHOTO_LIMIT } from "../services/client-order";
import { combineOptions, createChangeRequest, listOrderChangeRequests } from "../controllers/change-requests.controller";
import { authenticate, authorize, requireSuperAdmin , denyReadOnlyMutations } from "../middlewares/auth.middleware";
import { OMS_ROLES } from "../utils/roles";

const router = Router();

// Tighter limit on email export: 15 emails per 15 minutes per person
const emailExportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: userOrIpKey,
  message: { message: "Email export limit reached. Please try again later." },
});

router.use(authenticate);
// The notes thread is for everyone working on an order, field staff and the Operation
// Manager included, so it sits ahead of the OMS-only and read-only rules. The controller
// checks each person is on the order.
router.get("/:id/notes", getOrderNotes);
router.post("/:id/notes", addOrderNote);
// Order data (amounts, clients, invoices) is for OMS roles only. Field staff and the Cost
// Control Manager get the order details they need through their own portals.
// The Cost Control Manager may open one order from a payment request, with what
// each line is worth but no client bill or payment (owner, 2026-12-24). Everyone else falls through to the routes below.
router.get("/:id(\\d+)", (req, res, next) => (req.user!.role === "COST_CONTROL_MANAGER" ? getOrder(req, res) : next()));
// The Designer reads every order without its money and sets only where its design files are.
router.get("/", (req, res, next) => (req.user!.role === "DESIGNER" ? getOrders(req, res) : next()));
router.get("/:id(\\d+)", (req, res, next) => (req.user!.role === "DESIGNER" ? getOrder(req, res) : next()));
router.put("/:id(\\d+)/design", authorize("DESIGNER", "ADMIN"), denyReadOnlyMutations, setDesignPath);
router.use(authorize(...OMS_ROLES));
// Emailing an export changes no record, so it sits ahead of the read-only rule and the
// Operation Manager may use it like the download.
router.post("/export/email", authorize("CSM", "ADMIN", "OPERATION_MANAGER", "ACCOUNTS"), emailExportLimiter, emailExport);
// Direct install, no printing (2026-12-13): the order's CSM, the Production Manager or an admin.
// The Production Manager books the field teams, so this one change sits ahead of the read-only rule.
router.put("/:orderId/stores/:storeId/printing", authorize("CSM", "OPERATION_MANAGER", "ADMIN"), setStorePrinting);
// Installation (owner, 2026-12-20): a store or a single line, by the order's CSM, the Production
// Manager or an admin, so it too sits ahead of the read-only rule.
router.put("/:orderId/stores/install", authorize("CSM", "OPERATION_MANAGER", "ADMIN"), markStoresInstalled);
router.put("/:orderId/stores/:storeId/install", authorize("CSM", "OPERATION_MANAGER", "ADMIN"), markStoreInstalled);
router.put("/:orderId/items/:itemId/install", authorize("CSM", "OPERATION_MANAGER", "ADMIN"), markLineInstalled);
// Clearing overdue work (owner, 2026-12-26): the Production Manager may put lines on a machine and
// mark them made, as the Production Executive does.
router.patch("/:orderId/items/machine", authorize("PRODUCTION_MANAGER", "OPERATION_MANAGER", "ADMIN"), setItemsMachine);
router.post("/production/complete", authorize("PRODUCTION_MANAGER", "OPERATION_MANAGER", "ADMIN"), completeProduction);
router.use(denyReadOnlyMutations);

// The client's side of an order (owner, 2026-12-30): news, their rating, and photos to check.
router.get("/:id(\\d+)/client", authorize("CSM", "ADMIN", "OPERATION_MANAGER"), orderClientSide);
router.get("/:id(\\d+)/client/photos/:photoId", authorize("CSM", "ADMIN", "OPERATION_MANAGER"), orderPhoto);
router.post("/:id(\\d+)/client/updates", authorize("CSM", "ADMIN"), addOrderUpdate);
router.delete("/:id(\\d+)/client/updates/:updateId", authorize("CSM", "ADMIN"), removeOrderUpdate);
router.put("/:id(\\d+)/client/reply", authorize("CSM", "ADMIN"), replyToFeedback);
router.post("/:id(\\d+)/client/photos", authorize("CSM", "ADMIN"), rawUpload(PHOTO_LIMIT, "5 MB"), addOrderPhoto);
router.put("/:id(\\d+)/client/photos", authorize("CSM", "ADMIN"), showOrderPhotos);
router.post("/:id(\\d+)/client/photos/:photoId/retake", authorize("CSM", "ADMIN"), retakeOrderPhoto);
router.delete("/:id(\\d+)/client/photos/:photoId", authorize("CSM", "ADMIN"), removeOrderPhoto);
router.put("/:id(\\d+)/client/recces/:recceId", authorize("CSM", "ADMIN"), showReccePhotos);

router.get("/export", authorize("CSM", "ADMIN", "OPERATION_MANAGER", "ACCOUNTS"), exportOrders);
router.get("/export/recipients", authorize("CSM", "ADMIN", "OPERATION_MANAGER", "ACCOUNTS"), getRecentRecipients);
router.get("/template", authorize("CSM", "ADMIN"), orderTemplate);
// Bulk upload: any CSM for their own orders; among admins, the super admin. `raw` accepts the
// uploaded .xlsx as the request body.
const bulkUploader: RequestHandler = (req, res, next) =>
  req.user!.role === "ADMIN" ? requireSuperAdmin(req, res, next) : next();
router.post("/bulk/preview", authorize("CSM", "ADMIN"), bulkUploader, raw({ type: () => true, limit: "10mb" }), previewBulkOrders);
router.post("/bulk", authorize("CSM", "ADMIN"), bulkUploader, createBulkOrders);
router.get("/", getOrders);
router.get("/:id", getOrder);
router.post("/", authorize("CSM", "ADMIN"), createOrder);
router.post("/start", authorize("ADMIN"), startOrder);
router.put("/:id", authorize("CSM", "ADMIN"), updateOrder);
// Header edits are separate from line items: they stay open later in the pipeline, and
// they are not restricted to the CSM who raised the order.
router.patch("/:id/details", authorize("CSM", "ADMIN"), updateOrderDetails);
router.post("/:id/stores", authorize("CSM", "ADMIN"), addStore);
router.patch("/:orderId/stores/:storeId", authorize("CSM", "ADMIN"), updateStore);
router.patch("/:orderId/items/po", authorize("CSM", "ADMIN"), updateLinePos);
router.delete("/:orderId/stores/:storeId", authorize("CSM", "ADMIN"), deleteStore);
// Deleting is for untouched orders only (checked in the controller), and only by the super
// admin; anything else is closed instead (GAP-F01).
router.post("/out-of-base-city", authorize("CSM", "ADMIN"), farLocations);
router.delete("/:id/transport", authorize("CSM", "ADMIN"), removeTransport);
router.delete("/:id", authorize("ADMIN"), requireSuperAdmin, deleteOrder);
// The CSM sends an installation back with a reason until the store is on a bill (2026-12-20).
router.post("/:orderId/stores/:storeId/reject-install", authorize("CSM", "ADMIN"), rejectInstall);
// The CSM takes back an automatic installation until the first bill (D18).
router.post("/:orderId/stores/:storeId/undo-auto-install", authorize("CSM", "ADMIN"), undoAutoInstall);
// An order can carry several invoices, each covering its own set of stores.
router.post("/:id/invoices", authorize("ACCOUNTS", "ADMIN"), createInvoice);
router.put("/:orderId/invoices/:invoiceId/payment", authorize("ACCOUNTS", "ADMIN"), recordInvoicePayment);
router.patch("/:orderId/invoices/:invoiceId/billing", authorize("ACCOUNTS", "ADMIN"), editInvoiceBilling);
router.patch("/:orderId/invoices/:invoiceId/payment-edit", authorize("ACCOUNTS", "ADMIN"), editInvoicePayment);
// Payments sit on the order, apart from its bills (2026-12-22).
router.get("/:id/payments", authorize("ACCOUNTS", "ADMIN"), getOrderPayments);
router.post("/:id/payments", authorize("ACCOUNTS", "ADMIN"), recordOrderPayment);
router.post("/:id/payments/move", authorize("ACCOUNTS", "ADMIN"), moveOrderPayment);
router.post("/:id/payments/correct", authorize("ADMIN"), correctOrderPayment);
router.get("/:id/follow-ups", authorize("ADMIN","ACCOUNTS","CSM"), getFollowUps);
router.post("/invoice-reminders", authorize("ACCOUNTS", "ADMIN"), remindInvoiceDetails);
router.post("/:id/follow-ups", authorize("CSM", "ACCOUNTS", "ADMIN"), createFollowUp);
router.put("/:id/close", authorize("ADMIN"), closeOrder);
router.put("/:id/force-close", authorize("ADMIN"), requireSuperAdmin, forceCloseOrder);
// Any Admin, at once (owner, 2027-01-01). A CSM asks with a change request.
router.post("/:id/cancel", authorize("ADMIN"), cancelOrderNow);
router.post("/:id/reopen", authorize("ADMIN"), reopenClosedOrder);
// Accounts asks to close a billed order short; the admin decides under /api/billing (D14 b).
router.post("/:id/close-requests", authorize("ACCOUNTS", "ADMIN"), requestCloseShort);
// The admin sets what the order is worth (D14 c).
router.post("/:id/value", authorize("ADMIN"), setOrderValue);
router.patch("/:orderId/items/:itemId/flag", authorize("CSM", "ADMIN"), flagOrderItem);
router.put("/:orderId/items/:itemId/remark", authorize("ADMIN"), setItemLossRemark);
// Extra / Less Amount: the order's CSM requests, an admin decides. Whole-order ones sit on a store.
router.post("/:orderId/items/:itemId/adjustment-request", authorize("CSM"), requestItemAdjustment);
router.post("/:id/adjustments", authorize("CSM", "ADMIN"), createOrderAdjustment);
// Change Request: essential edits, combining orders, anything else — the admin decides.
router.get("/:id/change-requests", authorize("ADMIN","ACCOUNTS","CSM"), listOrderChangeRequests);
router.get("/:id/combine-options", authorize("CSM", "ADMIN"), combineOptions);
router.post("/:id/change-requests", authorize("CSM", "ADMIN"), createChangeRequest);
router.patch("/:orderId/adjustments/:adjustmentId", authorize("ADMIN"), decideOrderAdjustment);
router.patch("/:orderId/items/:itemId/complete", authorize("PRODUCTION", "PRODUCTION_MANAGER", "ADMIN"), completeOrderItem);
router.post("/:orderId/items/:itemId/return", authorize("PRODUCTION"), returnOrderItem);

export default router;
