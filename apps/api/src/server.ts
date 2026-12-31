// Config import must come first — it loads dotenv and validates required env vars.
import { PORT } from "./utils/config";

import app from "./app";
import { initEmailService } from "./services/email.service";
import { startEmailSender } from "./services/email/outbox";
import { startWhatsAppSender } from "./services/whatsapp/outbox";
import { startPaymentReminders } from "./services/payment-reminders";
import { startBankReminders } from "./services/bank-reminders";
import { startLeadAlerts } from "./services/lead-alerts";
import { startClientTicketAlerts } from "./services/client-ticket-alerts";
import { startClientStageAlerts } from "./services/client-stage-alerts";
import { startClientStatements } from "./services/client-statement";
import { startDaySheetReminders } from "./services/day-sheet";
import { startAttendanceTimer } from "./services/attendance";
import { startTrackingCleanup } from "./services/tracking";
import { startChatCleanup } from "./services/chat";
import { startAutoInstall } from "./services/auto-install";
import { startRateCardDigest } from "./services/rate-card-digest";
import { startFyArchive } from "./services/fy-archive";
import { startCashArchive } from "./services/cash-archive";
import { startBackupCleanup } from "./services/fy-backup";
import { startRecceWorker } from "./services/recce/job";
import { installPushHook } from "./services/push.service";

// Every notification written from here on also goes out as a push alert (when VAPID keys are set).
installPushHook();

// A promise nobody caught is a bug in one request or job, not a reason to stop the API for
// everyone, which is what Node does by default. An uncaught exception still ends the process.
process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));

app.listen(PORT, async () => {
  console.log(`Server listening on port ${PORT}`);
  await initEmailService();
  startEmailSender();
  startWhatsAppSender();
  startPaymentReminders();
  startBankReminders();
  startLeadAlerts();
  startClientTicketAlerts();
  startClientStatements();
  startClientStageAlerts();
  startDaySheetReminders();
  startAutoInstall();
  startAttendanceTimer();
  startTrackingCleanup();
  startChatCleanup();
  startRateCardDigest();
  startFyArchive();
  startBackupCleanup();
  startCashArchive();
  void startRecceWorker();
});
