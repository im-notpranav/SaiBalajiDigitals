// Config import must come first — it loads dotenv and validates required env vars.
import { CLIENT_URL, NODE_ENV } from "./utils/config";
import { shortClientMessages } from "./middlewares/short-client-messages";

import express from "express";
import compression from "compression";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { userOrIpKey } from "./utils/rate-limit";
import { invalidateOnWrite } from "./utils/response-cache";
import { fyContext } from "./utils/fy";
import csmTargetsRoutes from "./routes/csm-targets.routes";
import csmRequestsRoutes from "./routes/csm-requests.routes";
import branchesRoutes from "./routes/branches.routes";
// Here, not with the routes below: the compiled build loads imports in the order written.
import { authenticate } from "./middlewares/auth.middleware";
import { errorHandler } from "./middlewares/errors";

/**
 * The Express app, without listening or background workers, so tests can drive it
 * directly. server.ts starts it.
 */
const app = express();

// Behind Cloudflare -> Caddy (Oracle) or Render: one proxy hop either way. Required for correct req.ip and rate limiting.
app.set("trust proxy", 1);

app.use(helmet());
// Long lists shrink a great deal for a phone on mobile data. The low level costs little of the
// small CPU share the free hosting gives; small replies are left as they are.
app.use(compression({ level: 4, threshold: 2048 }));

// Health checks sit ahead of CORS and the rate limiter so uptime monitors
// (which send no Origin and ping on a schedule) are never blocked or throttled.
import healthRoutes from "./routes/health.routes";
app.use("/health", healthRoutes);

// Support comma-separated origins so preview deployments don't need an API redeploy.
const allowedOrigins = CLIENT_URL.split(",").map((o) => o.trim()).filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    exposedHeaders: ["Content-Disposition", "X-Recce-Skipped"],
  })
);
app.use(cookieParser());
// A payment request with "No need to submit details" carries its bill photo with it (up to 5 MB,
// a third more as text), so only signed-in people may send a body that large, and only there.
// The QR of someone a CSM names comes the same way (up to 2 MB), also when it is sent again.
app.post("/api/payment-requests", authenticate, express.json({ limit: "11mb" }));
app.post("/api/payment-requests/:id/resubmit", authenticate, express.json({ limit: "4mb" }));
// A fuel refill carries its four photos with it (owner, 2026-12-28).
app.post("/api/fuel", authenticate, express.json({ limit: "12mb" }));
// A client payment entered by the CSM carries its photo with it (owner, 2026-12-29).
app.use("/api/billing/claims", authenticate, express.json({ limit: "8mb" }));
// A sheet being corrected is kept cell by cell, up to 5,000 rows.
app.use("/api/upload-fixes", authenticate, express.json({ limit: "8mb" }));
app.use(express.json({ limit: "1mb" }));
// Refusals name clients as the pages do: by short name (owner, 2026-12-25).
app.use("/api", shortClientMessages);

// AskEva's delivery reports arrive in bursts from a few addresses, so the webhook sits ahead
// of the per-IP limiter. It needs no login; a shared secret guards it instead.
import whatsappRoutes, { webhookRouter } from "./routes/whatsapp.routes";
import reportsRoutes from "./routes/reports.routes";
import productionCostsRoutes from "./routes/production-costs.routes";
import changeRequestsRoutes from "./routes/change-requests.routes";
import approvalsRoutes from "./routes/approvals.routes";
import rateCardsRoutes from "./routes/rate-cards.routes";
import { machinesRouter, productionRouter } from "./routes/machines.routes";
import orderBlocksRoutes from "./routes/order-blocks.routes";
import billingRoutes from "./routes/billing.routes";
import lumpSumRoutes from "./routes/lump-sum.routes";
import productionTrackerRoutes from "./routes/production-tracker.routes";
import daySheetsRoutes from "./routes/day-sheets.routes";
import overdueTasksRoutes from "./routes/overdue-tasks.routes";
import trackingRoutes, { phoneRouter } from "./routes/tracking.routes";
import { receivePunches } from "./controllers/bio.controller";
// Field staff's phones send their location here all day; see tracking.routes.ts for why it is first.
app.use("/api/track", phoneRouter);
// Punches from the office machines, passed on by the receiver on this same server. It sends a sign
// of life every minute, so it stays ahead of the reply cache and the limiter too.
// A call that fails (a wrong key above all) is counted, a saved batch never: the receiver is not
// slowed, guessing the key is.
const bioGuessLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: () => NODE_ENV === "test",
  message: { message: "Too many requests. Please slow down." },
});
app.post("/api/bio/punches", bioGuessLimit, receivePunches);
// Any successful change clears the short-lived reply cache (utils/response-cache.ts).
app.use("/api", invalidateOnWrite);
// The financial year picked in the top bar, read once for every route (change list 2026-12-12 B).
app.use("/api", fyContext);
app.use("/api/webhooks", webhookRouter);

// Global rate limit: 300 requests per minute per signed-in person, and per address for everyone
// signed out, which covers the login page of a full office at nine.
// The API test suite sends far more than that from one address, so it is off under test.
app.use(
  rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userOrIpKey,
    skip: () => NODE_ENV === "test",
    message: { message: "Too many requests. Please slow down." },
  })
);

import authRoutes from "./routes/auth.routes";
import ordersRoutes from "./routes/orders.routes";
import usersRoutes from "./routes/users.routes";
import dashboardRoutes from "./routes/dashboard.routes";
import clientsRoutes from "./routes/clients.routes";
import mediaRoutes from "./routes/media.routes";
import adminRoutes from "./routes/admin.routes";
import notificationsRoutes from "./routes/notifications.routes";
import fieldStaffRoutes from "./routes/field-staff.routes";
import mastersRoutes from "./routes/masters.routes";
import workJobsRoutes from "./routes/work-jobs.routes";
import csmJobsRoutes from "./routes/csm-jobs.routes";
import myRoutes from "./routes/my.routes";
import leaveRoutes from "./routes/leave.routes";
import overtimeRoutes from "./routes/overtime.routes";
import customJobsRoutes from "./routes/custom-jobs.routes";
import holidaysRoutes from "./routes/holidays.routes";
import notesRoutes from "./routes/notes.routes";
import chatRoutes from "./routes/chat.routes";
import paymentRequestsRoutes from "./routes/payment-requests.routes";
import payQrRoutes from "./routes/pay-qr.routes";
import employeeBankRoutes from "./routes/employee-bank.routes";
import banksRoutes from "./routes/banks.routes";
import masterLibraryRoutes from "./routes/master-library.routes";
import allocationSheetRoutes from "./routes/allocation-sheet.routes";
import zoneBoardRoutes from "./routes/zone-board.routes";
import fyArchiveRoutes from "./routes/fy-archive.routes";
import emailsRoutes from "./routes/emails.routes";
import recceRoutes from "./routes/recce.routes";
import quotationRoutes from "./routes/quotations.routes";
import leadsRoutes from "./routes/leads.routes";
import clientTicketsRoutes from "./routes/client-tickets.routes";
import clientPortalRoutes from "./routes/client-portal.routes";
import clientAccessRoutes from "./routes/client-access.routes";
import attendanceRoutes from "./routes/attendance.routes";
import attendanceRequestsRoutes from "./routes/attendance-requests.routes";
import payrollRoutes, { myPayRoutes } from "./routes/payroll.routes";
import draftsRoutes from "./routes/drafts.routes";
import uploadFixesRoutes from "./routes/upload-fixes.routes";
import fuelRoutes from "./routes/fuel.routes";
import fuelCardsRoutes from "./routes/fuel-cards.routes";
import navRoutes from "./routes/nav.routes";
import myRequestsRoutes from "./routes/my-requests.routes";
import approvalsHistoryRoutes from "./routes/approvals-history.routes";
import pendingTasksRoutes from "./routes/pending-tasks.routes";
import pettyCashRoutes from "./routes/petty-cash.routes";
import inventoryRoutes from "./routes/inventory.routes";
import { publicFile as recceShareFile } from "./controllers/recce.controller";

app.use("/api/auth", authRoutes);
app.use("/api/orders", ordersRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/clients", clientsRoutes);
app.use("/api/media", mediaRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/field-staff", fieldStaffRoutes);
app.use("/api/masters", mastersRoutes);
app.use("/api/work-jobs", workJobsRoutes);
app.use("/api/csm-jobs", csmJobsRoutes);
app.use("/api/leave", leaveRoutes);
app.use("/api/overtime", overtimeRoutes);
app.use("/api/custom-jobs", customJobsRoutes);
app.use("/api/holidays", holidaysRoutes);
app.use("/api/notes", notesRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/payment-requests", paymentRequestsRoutes);
app.use("/api/pay-qr", payQrRoutes);
app.use("/api/employee-bank", employeeBankRoutes);
app.use("/api/banks", banksRoutes);
app.use("/api/master-library", masterLibraryRoutes);
app.use("/api/fy-archive", fyArchiveRoutes);
app.use("/api/allocation-sheet", allocationSheetRoutes);
app.use("/api/zone-board", zoneBoardRoutes);
app.use("/api/my", myRoutes);
app.use("/api/whatsapp", whatsappRoutes);
app.use("/api/emails", emailsRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/production-costs", productionCostsRoutes);
app.use("/api/change-requests", changeRequestsRoutes);
app.use("/api/approvals", approvalsRoutes);
app.use("/api/rate-cards", rateCardsRoutes);
app.use("/api/upload-fixes", uploadFixesRoutes);
app.use("/api/machines", machinesRouter);
app.use("/api/production", productionRouter);
app.use("/api/order-blocks", orderBlocksRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/lump-sum", lumpSumRoutes);
app.use("/api/production-tracker", productionTrackerRoutes);
app.use("/api/day-sheets", daySheetsRoutes);
app.use("/api/overdue-tasks", overdueTasksRoutes);
app.use("/api/recces", recceRoutes);
app.use("/api/quotations", quotationRoutes);
app.use("/api/leads", leadsRoutes);
app.use("/api/client-requests", clientTicketsRoutes);
app.use("/api/client-portal", clientPortalRoutes);
app.use("/api/client-access", clientAccessRoutes);
app.use("/api/fuel", fuelRoutes);
app.use("/api/fuel-cards", fuelCardsRoutes);
app.use("/api/branches", branchesRoutes);
app.use("/api/csm-targets", csmTargetsRoutes);
app.use("/api/csm-requests", csmRequestsRoutes);
app.use("/api/nav", navRoutes);
app.use("/api/my-requests", myRequestsRoutes);
app.use("/api/approvals-history", approvalsHistoryRoutes);
app.use("/api/pending-tasks", pendingTasksRoutes);
app.use("/api/petty-cash", pettyCashRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/attendance-requests", attendanceRequestsRoutes);
app.use("/api/payroll", payrollRoutes);
app.use("/api/my-pay", myPayRoutes);
app.use("/api/tracking", trackingRoutes);
app.use("/api/drafts", draftsRoutes);
// A Recce PDF/PPT by a signed share link, no sign-in (owner, 2026-12-14; utils/recce-share.ts).
app.get("/api/recce-share/:token", recceShareFile);

// Last, so it hears of errors from every route above.
app.use(errorHandler);

export default app;
