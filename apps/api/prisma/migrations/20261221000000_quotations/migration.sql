-- Quotations / estimations a CSM sends a client (owner, 2026-12-14). Numbered SBDYYMMDD001.
CREATE TYPE "QuotationStatus" AS ENUM ('DRAFT', 'SENT', 'APPROVED', 'LOST', 'CONVERTED');

CREATE TABLE "QuotationSequence" (
    "day_code" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "QuotationSequence_pkey" PRIMARY KEY ("day_code")
);

CREATE TABLE "Quotation" (
    "id" SERIAL NOT NULL,
    "quote_no" TEXT NOT NULL,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "client_id" INTEGER NOT NULL,
    "client_name" TEXT NOT NULL,
    "to_address" TEXT NOT NULL DEFAULT '',
    "to_gstin" TEXT NOT NULL DEFAULT '',
    "attn_title" TEXT NOT NULL DEFAULT 'Mr.',
    "attn_name" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "quote_date" DATE NOT NULL,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "gst" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "grand_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "created_by" INTEGER NOT NULL,
    "sent_at" TIMESTAMP(3),
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Quotation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "QuotationItem" (
    "id" SERIAL NOT NULL,
    "quotation_id" INTEGER NOT NULL,
    "s_no" INTEGER NOT NULL,
    "store_name" TEXT NOT NULL,
    "area_name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "width_in" DECIMAL(10,2) NOT NULL,
    "height_in" DECIMAL(10,2) NOT NULL,
    "qty" DECIMAL(10,2) NOT NULL,
    "total_sft" DECIMAL(12,2) NOT NULL,
    "rate" DECIMAL(10,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "measurement_no" TEXT,
    "recce_work_id" INTEGER,
    "order_id" INTEGER,
    "order_no" TEXT,
    CONSTRAINT "QuotationItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Quotation_quote_no_key" ON "Quotation"("quote_no");
CREATE INDEX "Quotation_client_id_idx" ON "Quotation"("client_id");
CREATE INDEX "Quotation_created_by_idx" ON "Quotation"("created_by");
CREATE INDEX "Quotation_status_idx" ON "Quotation"("status");
CREATE INDEX "Quotation_quote_date_idx" ON "Quotation"("quote_date");
CREATE INDEX "QuotationItem_quotation_id_idx" ON "QuotationItem"("quotation_id");
CREATE INDEX "QuotationItem_order_id_idx" ON "QuotationItem"("order_id");

ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "QuotationItem" ADD CONSTRAINT "QuotationItem_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
