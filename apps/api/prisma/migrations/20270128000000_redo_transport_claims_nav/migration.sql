-- Owner's change list of 2026-12-29: reprint and warranty as lines of their own, one transportation
-- line per order, papers on a bill request, client payments entered by the CSM, a cash customer that
-- waits for its area, and each person's own menu.
-- CreateEnum
CREATE TYPE "RedoKind" AS ENUM ('REPRINT', 'URGENT_REPRINT', 'WARRANTY');

-- CreateEnum
CREATE TYPE "RedoState" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "BillAttachmentKind" AS ENUM ('PO', 'WORK_DETAILS', 'ANNEXURE', 'OTHER');

-- CreateEnum
CREATE TYPE "PaymentClaimKind" AS ENUM ('ADVANCE', 'PARTIAL', 'BILL');

-- CreateEnum
CREATE TYPE "PaymentClaimStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "is_transport" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "redo_at" TIMESTAMP(3),
ADD COLUMN     "redo_by" INTEGER,
ADD COLUMN     "redo_decided_at" TIMESTAMP(3),
ADD COLUMN     "redo_decided_by" INTEGER,
ADD COLUMN     "redo_kind" "RedoKind",
ADD COLUMN     "redo_note" TEXT,
ADD COLUMN     "redo_of_id" INTEGER,
ADD COLUMN     "redo_reason" TEXT,
ADD COLUMN     "redo_state" "RedoState",
ADD COLUMN     "transport_km" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "Media" ADD COLUMN     "is_transport" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "MasterNameRequest" ADD COLUMN     "waits_for_id" INTEGER;

-- CreateTable
CREATE TABLE "BillRequestAttachment" (
    "id" SERIAL NOT NULL,
    "bill_request_id" INTEGER NOT NULL,
    "kind" "BillAttachmentKind" NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "uploaded_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillRequestAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientPaymentClaim" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "invoice_id" INTEGER,
    "kind" "PaymentClaimKind" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "paid_on" TIMESTAMP(3) NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "remarks" TEXT NOT NULL,
    "photo_name" TEXT NOT NULL,
    "photo_mime" TEXT NOT NULL,
    "photo_size" INTEGER NOT NULL,
    "photo_storage" TEXT NOT NULL DEFAULT 'db',
    "photo_key" TEXT,
    "photo_data" BYTEA,
    "status" "PaymentClaimStatus" NOT NULL DEFAULT 'PENDING',
    "submitted_by" INTEGER,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "order_payment_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientPaymentClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NavPreference" (
    "user_id" INTEGER NOT NULL,
    "role" "Role" NOT NULL,
    "favourites" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ordered" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NavPreference_pkey" PRIMARY KEY ("user_id","role")
);

-- CreateTable
CREATE TABLE "NavUse" (
    "user_id" INTEGER NOT NULL,
    "role" "Role" NOT NULL,
    "path" TEXT NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 1,
    "last_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavUse_pkey" PRIMARY KEY ("user_id","role","path")
);

-- CreateIndex
CREATE INDEX "BillRequestAttachment_bill_request_id_idx" ON "BillRequestAttachment"("bill_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPaymentClaim_order_payment_id_key" ON "ClientPaymentClaim"("order_payment_id");

-- CreateIndex
CREATE INDEX "ClientPaymentClaim_order_id_idx" ON "ClientPaymentClaim"("order_id");

-- CreateIndex
CREATE INDEX "ClientPaymentClaim_status_idx" ON "ClientPaymentClaim"("status");

-- CreateIndex
CREATE INDEX "OrderItem_redo_of_id_idx" ON "OrderItem"("redo_of_id");

-- CreateIndex
CREATE INDEX "OrderItem_redo_state_idx" ON "OrderItem"("redo_state");

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_redo_of_id_fkey" FOREIGN KEY ("redo_of_id") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillRequestAttachment" ADD CONSTRAINT "BillRequestAttachment_bill_request_id_fkey" FOREIGN KEY ("bill_request_id") REFERENCES "BillRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillRequestAttachment" ADD CONSTRAINT "BillRequestAttachment_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_order_payment_id_fkey" FOREIGN KEY ("order_payment_id") REFERENCES "OrderPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NavPreference" ADD CONSTRAINT "NavPreference_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NavUse" ADD CONSTRAINT "NavUse_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One transportation line per order, and one line item that stands for it.
CREATE UNIQUE INDEX "OrderItem_one_transport_key" ON "OrderItem" ("order_id") WHERE "is_transport";
CREATE UNIQUE INDEX "Media_one_transport_key" ON "Media" ("is_transport") WHERE "is_transport";
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_amount_check" CHECK ("amount" > 0);
-- The list's own transportation item is used when there is one: the plain name first.
UPDATE "Media" SET "is_transport" = true, "rate_varies" = true, "is_active" = true
WHERE "id" = (
  SELECT m."id" FROM "Media" m
  WHERE m."name" ILIKE 'transport%'
  ORDER BY (lower(m."name") IN ('transportation', 'transport', 'transportation charges', 'transport charges')) DESC, m."is_active" DESC, m."id"
  LIMIT 1
);
INSERT INTO "Media" ("name", "is_transport", "rate_varies", "per_piece", "updated_at")
SELECT 'Transportation', true, true, true, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "Media" WHERE "is_transport");
