-- Owner, 2026-12-28.
-- 1. What each line item costs to make, for Profit & Loss. Super Admin only. A rate counts from its
--    date; the first one also covers every order before it. It keeps the unit it was given in.
CREATE TABLE "ProductionRate" (
    "id" SERIAL NOT NULL,
    "media_id" INTEGER NOT NULL,
    "rate" DECIMAL(10,2) NOT NULL,
    "per_piece" BOOLEAN NOT NULL DEFAULT false,
    "effective_from" DATE NOT NULL,
    "note" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductionRate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProductionRate_rate_check" CHECK ("rate" >= 0)
);
CREATE UNIQUE INDEX "ProductionRate_media_id_effective_from_key" ON "ProductionRate"("media_id", "effective_from");
ALTER TABLE "ProductionRate" ADD CONSTRAINT "ProductionRate_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 2. Fixed monthly costs (salaries, rent, electricity), typed by the Super Admin.
CREATE TABLE "OverheadCost" (
    "id" SERIAL NOT NULL,
    "month" DATE NOT NULL,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OverheadCost_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OverheadCost_amount_check" CHECK ("amount" > 0)
);
CREATE INDEX "OverheadCost_month_idx" ON "OverheadCost"("month");

-- 3. Why a CSM typed a rate below the minimum.
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_reason" TEXT;

-- 4. The minimum rate is the Super Admin's alone: take the figure out of notices already sent.
UPDATE "Notification" SET "body" = regexp_replace("body", ' \(standard ₹[0-9,.]+\)', '', 'g') WHERE "body" ~ '\(standard ₹[0-9,.]+\)';
UPDATE "Notification" SET "body" = regexp_replace("body", 'below the standard ₹[0-9,]+(\.[0-9]+)?', 'below the allowed rate', 'g') WHERE "body" ~ 'below the standard ₹';
