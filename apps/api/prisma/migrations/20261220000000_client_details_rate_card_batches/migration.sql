-- Client: billing address, GSTIN and the house-company flag (2026-12-14).
ALTER TABLE "Client" ADD COLUMN "address" TEXT;
ALTER TABLE "Client" ADD COLUMN "gstin" TEXT;
ALTER TABLE "Client" ADD COLUMN "is_house" BOOLEAN NOT NULL DEFAULT false;

-- The Sai Balaji Digitals companies are house clients: every CSM manages their rate cards.
UPDATE "Client" SET "is_house" = true WHERE "name" ILIKE 'sai balaji digitals%';

-- Rate cards: an uploaded sheet replaces the client's whole card. Old rows are kept as REPLACED.
ALTER TYPE "RateCardStatus" ADD VALUE IF NOT EXISTS 'REPLACED';
ALTER TABLE "RateCard" ADD COLUMN "batch" TEXT;
ALTER TABLE "RateCard" ADD COLUMN "replaced_at" TIMESTAMP(3);
CREATE INDEX "RateCard_batch_idx" ON "RateCard"("batch");
