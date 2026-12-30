-- Owner, 2026-12-30: a payment request is paid on a mobile number or on the person's UPI QR, in
-- place of a typed UPI ID. Older requests keep the UPI ID they were made with.
ALTER TYPE "PaymentUpiMethod" ADD VALUE 'QR';

-- Every QR ever saved. The newest of a person is the one in use; the older ones stay, so a paid
-- request still shows the QR it was paid on. A QR with no person belongs to one request only.
CREATE TABLE "PayQr" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayQr_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PayQr_user_id_id_idx" ON "PayQr"("user_id", "id");
ALTER TABLE "PayQr" ADD CONSTRAINT "PayQr_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayQr" ADD CONSTRAINT "PayQr_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PaymentRequest" ADD COLUMN "qr_id" INTEGER;
CREATE INDEX "PaymentRequest_qr_id_idx" ON "PaymentRequest"("qr_id");
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_qr_id_fkey" FOREIGN KEY ("qr_id") REFERENCES "PayQr"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Paid on a number or a QR. Only a payee given by name may have neither, and never once the money is sent.
ALTER TABLE "PaymentRequest" DROP CONSTRAINT "PaymentRequest_upi_check";
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_upi_check"
    CHECK ("upi_id" IS NOT NULL OR "qr_id" IS NOT NULL OR ("payee_name" IS NOT NULL AND "status" NOT IN ('PAID', 'CLOSED')));
