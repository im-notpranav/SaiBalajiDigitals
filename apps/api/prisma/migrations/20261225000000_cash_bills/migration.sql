-- Cash customers (owner, 2026-12-20): a client marked cash is billed by itself when its order is
-- installed, on its own number series CASH/26-27/0001, and goes straight to payment to collect.
ALTER TABLE "Client" ADD COLUMN "is_cash" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Client" SET "is_cash" = true WHERE lower(trim("name")) IN ('cash customer', 'cash customers');

-- Bills raised by the system rather than typed in by the accountant.
ALTER TABLE "Invoice" ADD COLUMN "is_cash" BOOLEAN NOT NULL DEFAULT false;

-- One counter per financial year: "26-27" -> last number used.
CREATE TABLE "CashInvoiceSequence" (
    "fy_code" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "CashInvoiceSequence_pkey" PRIMARY KEY ("fy_code")
);
