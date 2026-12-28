-- Owner, 2026-12-28.
-- 1. A line item is charged per square foot or per piece. The order and quotation line keep the unit
--    they were made with, so changing the line item later moves no old amount.
ALTER TABLE "Media" ADD COLUMN "per_piece" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OrderItem" ADD COLUMN "per_piece" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "QuotationItem" ADD COLUMN "per_piece" BOOLEAN NOT NULL DEFAULT false;

-- 2. A CSM's rate below the standard rate waits for approval, and holds the order's bill till then.
--    Lines saved before this have no state and are left alone.
CREATE TYPE "LowRateState" AS ENUM ('PENDING', 'APPROVED', 'CHANGED');
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_state" "LowRateState";
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_asked" DECIMAL(10,2);
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_standard" DECIMAL(10,2);
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_by" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_at" TIMESTAMP(3);
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_decided_by" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN "low_rate_decided_at" TIMESTAMP(3);
CREATE INDEX "OrderItem_low_rate_waiting_idx" ON "OrderItem"("order_id") WHERE "low_rate_state" = 'PENDING';

-- 3. A CSM's request for a client that is already there: the one it may be the same as.
ALTER TABLE "MasterNameRequest" ADD COLUMN "same_as_id" INTEGER;

-- 4. Every client has an SBDC number. Those without one (OLD-SBD001, or none) take the next free
--    numbers, A to Z. A client that already has an SBDC number keeps it.
WITH top AS (
  SELECT COALESCE(MAX(substring("code" from 5)::int), 0) AS n FROM "Client" WHERE "code" ~ '^SBDC[0-9]{1,8}$'
), todo AS (
  SELECT "id", ROW_NUMBER() OVER (ORDER BY lower("name"), "id") AS k
  FROM "Client" WHERE "code" IS NULL OR "code" !~ '^SBDC[0-9]{1,8}$'
)
UPDATE "Client" c
SET "code" = 'SBDC' || CASE WHEN top.n + todo.k < 1000 THEN lpad((top.n + todo.k)::text, 3, '0') ELSE (top.n + todo.k)::text END
FROM todo, top
WHERE c."id" = todo."id";

-- An SAC code (a service) has six digits; an HSN code (goods) has eight.
ALTER TABLE "Media" DROP CONSTRAINT IF EXISTS "Media_hsn_check";
ALTER TABLE "Media" ADD CONSTRAINT "Media_hsn_check" CHECK ("hsn_code" IS NULL OR "hsn_code" ~ '^([0-9]{6}|[0-9]{8})$');
