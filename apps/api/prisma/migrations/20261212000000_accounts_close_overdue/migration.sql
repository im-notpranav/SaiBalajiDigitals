-- Role review phase 3 (2026-12-11): per-client credit days (D15), write-off on hand closes and
-- Accounts close-short requests (D14).
-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "credit_days" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "closed_by" INTEGER,
ADD COLUMN     "write_off_amount" DECIMAL(10,2);

-- CreateTable
CREATE TABLE "CloseRequest" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "short_amount" DECIMAL(10,2) NOT NULL,
    "status" "AdjustmentStatus" NOT NULL DEFAULT 'Requested',
    "requested_by" INTEGER,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloseRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CloseRequest_order_id_idx" ON "CloseRequest"("order_id");

-- CreateIndex
CREATE INDEX "CloseRequest_status_idx" ON "CloseRequest"("status");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloseRequest" ADD CONSTRAINT "CloseRequest_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloseRequest" ADD CONSTRAINT "CloseRequest_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloseRequest" ADD CONSTRAINT "CloseRequest_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

