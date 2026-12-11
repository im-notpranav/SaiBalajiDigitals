-- Role review phase 4 (2026-12-11): lump-sum orders (D17), payment bill block pass (D11),
-- auto-install after 48 hours (D18). Rate cards (D9/D10) need no schema change.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "is_lump_sum" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "OrderStore" ADD COLUMN     "auto_install_undone_at" TIMESTAMP(3),
ADD COLUMN     "installed_auto" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "payment_bill_pass" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "LumpSumRequest" (
    "id" SERIAL NOT NULL,
    "client_name" TEXT NOT NULL,
    "csm_user_id" INTEGER NOT NULL,
    "store_name" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "po_number" TEXT,
    "status" "AdjustmentStatus" NOT NULL DEFAULT 'Requested',
    "requested_by" INTEGER,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "order_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LumpSumRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LumpSumRequest_order_id_key" ON "LumpSumRequest"("order_id");

-- CreateIndex
CREATE INDEX "LumpSumRequest_status_idx" ON "LumpSumRequest"("status");

-- CreateIndex
CREATE INDEX "LumpSumRequest_csm_user_id_idx" ON "LumpSumRequest"("csm_user_id");

-- AddForeignKey
ALTER TABLE "LumpSumRequest" ADD CONSTRAINT "LumpSumRequest_csm_user_id_fkey" FOREIGN KEY ("csm_user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LumpSumRequest" ADD CONSTRAINT "LumpSumRequest_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LumpSumRequest" ADD CONSTRAINT "LumpSumRequest_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LumpSumRequest" ADD CONSTRAINT "LumpSumRequest_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

