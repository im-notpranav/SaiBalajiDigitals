-- Following up a bill asked of a CSM (owner, 2026-12-23): when it was last reminded, and the
-- date and reason the CSM gave. New columns only; no existing row is changed.
ALTER TABLE "BillRequest" ADD COLUMN "reminded_at" TIMESTAMP(3);
ALTER TABLE "BillRequest" ADD COLUMN "remind_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "BillRequest" ADD COLUMN "expected_on" DATE;
ALTER TABLE "BillRequest" ADD COLUMN "delay_reason" TEXT;
ALTER TABLE "BillRequest" ADD COLUMN "returned_at" TIMESTAMP(3);
