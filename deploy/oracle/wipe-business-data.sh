#!/usr/bin/env bash
# Fresh start (owner, 2026-12-16): erases every order, job, payment request, recce, quotation,
# notification and log, so the business starts clean. Order, Recce and quotation numbers start
# again from 1.
#
# KEPT: staff and client logins, clients, Locations (areas), media, machines, rate cards,
# CSM codes, vehicles, fuel cards, settings, email recipients and phone-alert sign-ups.
#
# It takes a backup first (the nightly backup job, to R2) and stops if that fails.
# It cannot be undone except by restoring that backup.
#
# Run on the server:  sudo bash /opt/sbd/app/deploy/oracle/wipe-business-data.sh
set -euo pipefail

DB_NAME=sbd_oms

[ "$(id -u)" -eq 0 ] || { echo "Run it with sudo."; exit 1; }

echo "This ERASES all orders, jobs, payments, recces, quotations, notifications and logs in $DB_NAME."
echo "Users, clients, Locations, media, machines, rate cards and settings stay."
read -r -p "Type ERASE to go on: " answer
[ "$answer" = "ERASE" ] || { echo "Stopped. Nothing changed."; exit 1; }

echo "Taking a backup first..."
systemctl start sbd-backup.service
if [ "$(systemctl show -p Result --value sbd-backup.service)" != "success" ]; then
  echo "The backup failed, so nothing was erased. See: journalctl -u sbd-backup -n 50"
  exit 1
fi
echo "Backup done."

systemctl stop sbd-api.service
trap 'systemctl start sbd-api.service' EXIT

# No CASCADE: if any kept table pointed at one of these, Postgres refuses and nothing is erased.
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d "$DB_NAME" <<'SQL'
BEGIN;
TRUNCATE TABLE
  "LeadEvent", "LeadMessage", "LeadFollowUp", "Lead", "LeadSequence",
  "ClientTicketEvent", "ClientTicketMessage", "ClientTicketPhoto", "ClientTicket", "ClientTicketSequence",
  "QuotationItem", "Quotation", "QuotationSequence",
  "RecceFileBlob", "RecceFile", "RecceShotBlob", "RecceShot", "RecceWork", "Recce", "RecceSequence",
  "PaymentAttachmentBlob", "PaymentAttachment", "PaymentRequestEvent", "PaymentRequest",
  "JobPhoto", "OrderUpdate", "OrderFeedback", "ClientStageAlert", "ClientStatement",
  "WorkJobStore", "WorkJobMember", "WorkJob", "RoutePlan",
  "LeaveRecord", "OvertimeEntry", "DaySheetEntry",
  "LumpSumRequest", "CloseRequest", "OrderBlockException",
  "ChangeRequest", "OrderNote", "PaymentFollowUp", "OrderAdjustment", "OrderItemAssignment",
  "OrderChangeLog", "OrderItem", "OrderStore", "Invoice", "Order", "OrderSequence",
  "MasterNameRequest", "Notification", "WhatsAppMessage", "EmailFile", "EmailMessage", "AuditLog"
RESTART IDENTITY;
-- The order series needs its one row back, or Settings and new orders fail. Start this
-- financial year (April to March, India time) after the 12 reserved numbers.
INSERT INTO "OrderSequence" ("id", "year_code", "last_number", "is_locked")
VALUES (1, to_char((now() AT TIME ZONE 'Asia/Kolkata') - interval '3 months', 'YY'), 12, false);
UPDATE "User" SET payment_bill_pass = false;
COMMIT;
SQL

echo "Done. The data is erased; the API is starting again."
echo "Photos and attachments already in R2 storage are no longer linked; they can be left there."
