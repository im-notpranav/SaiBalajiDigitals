-- Change list 2026-12-25 (day sheets, bill tax, recces given by the CSM, work given to others).

-- Tax on a bill, typed in rupees. bill_amount stays the amount before tax, which is what the order
-- value is checked against; the client pays both. Bills already raised carry no tax.
ALTER TABLE "Invoice" ADD COLUMN "tax_amount" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_tax_check" CHECK ("tax_amount" >= 0);
ALTER TABLE "BillRequest" ADD COLUMN "tax_amount" DECIMAL(10,2);

-- Work given to others is on a machine that makes nothing here. One named Other or Others becomes
-- it; without one, "Others" is added.
ALTER TABLE "Machine" ADD COLUMN "no_production" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Machine" SET "no_production" = true WHERE lower(trim("name")) IN ('other', 'others');
INSERT INTO "Machine" ("name", "sort_order", "no_production")
SELECT 'Others', COALESCE(MAX("sort_order"), 0) + 1, true FROM "Machine"
HAVING NOT bool_or("no_production") IS TRUE;

-- Day sheets: manual jobs can be completed and carry a reminder; everyone writes their own remark
-- beside the work listed for them.
ALTER TABLE "DaySheetEntry"
  ADD COLUMN "area" TEXT,
  ADD COLUMN "remarks" TEXT,
  ADD COLUMN "completed_at" TIMESTAMP(3),
  ADD COLUMN "remind_at" TIMESTAMP(3),
  ADD COLUMN "reminded_at" TIMESTAMP(3);
-- Rows written before today record work already done, so they do not come back as unfinished.
UPDATE "DaySheetEntry" SET "completed_at" = "created_at";
CREATE INDEX "DaySheetEntry_remind_at_idx" ON "DaySheetEntry"("remind_at");

CREATE TABLE "DaySheetRemark" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "ref_id" INTEGER NOT NULL,
    "remark" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DaySheetRemark_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DaySheetRemark_user_id_kind_ref_id_key" ON "DaySheetRemark"("user_id", "kind", "ref_id");
ALTER TABLE "DaySheetRemark" ADD CONSTRAINT "DaySheetRemark_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Order" ADD COLUMN "work_details" TEXT;

-- Who gave a recce to its paster.
ALTER TABLE "Recce" ADD COLUMN "assigned_by" INTEGER;
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_assigned_by_fkey"
    FOREIGN KEY ("assigned_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- "No need to submit details" closes once paid. Requests paid before that rule still wait in Paid
-- with nothing left to do, so they close as of their payment.
UPDATE "PaymentRequest"
   SET "status" = 'CLOSED', "closed_at" = COALESCE("paid_at", now() AT TIME ZONE 'UTC'), "closed_by" = "paid_by",
       "status_changed_at" = now() AT TIME ZONE 'UTC'
 WHERE "status" = 'PAID' AND NOT "bill_details_required";
