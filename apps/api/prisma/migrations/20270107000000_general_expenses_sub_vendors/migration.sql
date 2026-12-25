-- Change list 2026-12-25 (general expenses, sub vendors).

-- ORD{YY}0001 to 0020 are office expenses, not client work. The app adds this year's rows itself.
ALTER TABLE "Order" ADD COLUMN "is_general" BOOLEAN NOT NULL DEFAULT false;

-- Field work given to an outside vendor, by name and number.
ALTER TABLE "WorkJob" ADD COLUMN "sub_vendor_name" TEXT;
ALTER TABLE "WorkJob" ADD COLUMN "sub_vendor_phone" TEXT;

-- The order series starts after the reserved numbers.
UPDATE "OrderSequence" SET "last_number" = 20 WHERE "last_number" < 20;
