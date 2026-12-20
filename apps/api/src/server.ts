// Config import must come first — it loads dotenv and validates required env vars.
import { PORT } from "./utils/config";

import app from "./app";
import { initEmailService } from "./services/email.service";
import { startWhatsAppSender } from "./services/whatsapp/outbox";
import { startPaymentReminders } from "./services/payment-reminders";
import { startAutoInstall } from "./services/auto-install";
import { startRateCardDigest } from "./services/rate-card-digest";
import { startFyArchive } from "./services/fy-archive";
import { startRecceWorker } from "./services/recce/job";
import { installPushHook } from "./services/push.service";

// Every notification written from here on also goes out as a push alert (when VAPID keys are set).
installPushHook();

app.listen(PORT, async () => {
  console.log(`Server listening on port ${PORT}`);
  await initEmailService();
  startWhatsAppSender();
  startPaymentReminders();
  startAutoInstall();
  startRateCardDigest();
  startFyArchive();
  void startRecceWorker();
});
