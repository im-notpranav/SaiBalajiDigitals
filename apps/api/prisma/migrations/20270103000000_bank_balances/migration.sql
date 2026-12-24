-- Bank balances, extra payments and returned money (owner, 2026-12-24). New columns, one new
-- table and new enum values only; no existing row is changed.
-- CreateEnum
CREATE TYPE "BankEntryKind" AS ENUM ('BALANCE', 'MONEY_IN', 'PAYMENT', 'EXTRA', 'RETURN');

-- AlterEnum

ALTER TYPE "PaymentAction" ADD VALUE 'EXTRA_PAID';
ALTER TYPE "PaymentAction" ADD VALUE 'MONEY_RETURNED';

-- AlterTable
ALTER TABLE "BankAccount" ADD COLUMN "balance" DECIMAL(14,2),
ADD COLUMN "balance_set_at" TIMESTAMP(3),
ADD COLUMN "balance_set_by" INTEGER;

-- AlterTable
ALTER TABLE "PaymentRequest" ADD COLUMN "extra_amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN "returned_amount" DECIMAL(10,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "BankEntry" (
    "id" SERIAL NOT NULL,
    "bank_id" INTEGER NOT NULL,
    "kind" "BankEntryKind" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2),
    "request_id" INTEGER,
    "reference" TEXT,
    "note" TEXT,
    "created_by" INTEGER,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BankEntry_idempotency_key_key" ON "BankEntry"("idempotency_key");

-- CreateIndex
CREATE INDEX "BankEntry_bank_id_id_idx" ON "BankEntry"("bank_id", "id");

-- CreateIndex
CREATE INDEX "BankEntry_request_id_idx" ON "BankEntry"("request_id");

-- AddForeignKey
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_balance_set_by_fkey" FOREIGN KEY ("balance_set_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankEntry" ADD CONSTRAINT "BankEntry_bank_id_fkey" FOREIGN KEY ("bank_id") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankEntry" ADD CONSTRAINT "BankEntry_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "PaymentRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankEntry" ADD CONSTRAINT "BankEntry_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- What a request cost may now pass the amount asked, by the extra sent on it, and may fall to
-- nothing when it all came back. The old rule is replaced by this wider one.
ALTER TABLE "PaymentRequest" DROP CONSTRAINT "PaymentRequest_paid_amount_check";
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_paid_amount_check"
    CHECK ("paid_amount" IS NULL OR ("paid_amount" >= 0 AND "paid_amount" <= "amount" + "extra_amount"));
