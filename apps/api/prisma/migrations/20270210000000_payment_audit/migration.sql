-- Owner, 2026-12-30: the Super Admin ticks a paid request as audited, for the Expenses report.
ALTER TABLE "PaymentRequest" ADD COLUMN "audited_at" TIMESTAMP(3), ADD COLUMN "audited_by" INTEGER;
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_audited_by_fkey" FOREIGN KEY ("audited_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
