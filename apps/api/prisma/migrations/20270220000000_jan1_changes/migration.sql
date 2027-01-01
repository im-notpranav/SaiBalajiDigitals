-- Owner's list of 2027-01-01: cancelling an order, sending an approval back, the UPI number in bank
-- details, jobs that repeat daily, weekly or every few days, and a branch's own city as its Base City.

-- CreateEnum
CREATE TYPE "JobRepeat" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM');

-- AlterEnum
ALTER TYPE "ChangeRequestKind" ADD VALUE 'CANCEL_ORDER';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMP(3),
ADD COLUMN     "cancelled_by" INTEGER;

-- AlterTable
ALTER TABLE "EmployeeBank" ADD COLUMN     "upi_number" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "DaySheetEntry" ADD COLUMN     "batch" TEXT,
ADD COLUMN     "given_by" INTEGER;

-- AlterTable
ALTER TABLE "MonthlyJob" ADD COLUMN     "batch" TEXT,
ADD COLUMN     "every_days" INTEGER,
ADD COLUMN     "given_by" INTEGER,
ADD COLUMN     "repeat" "JobRepeat" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN     "weekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- AlterTable
ALTER TABLE "DaySheetRemark" ADD COLUMN     "done_at" TIMESTAMP(3),
ADD COLUMN     "hidden_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ApprovalReturn" (
    "id" SERIAL NOT NULL,
    "source" TEXT NOT NULL,
    "ref_id" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "returned_by" INTEGER,
    "user_id" INTEGER NOT NULL,
    "returned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "new_ref_id" INTEGER,

    CONSTRAINT "ApprovalReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApprovalReturn_user_id_resolved_at_idx" ON "ApprovalReturn"("user_id", "resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalReturn_source_ref_id_key" ON "ApprovalReturn"("source", "ref_id");

-- CreateIndex
CREATE INDEX "DaySheetEntry_batch_idx" ON "DaySheetEntry"("batch");

-- CreateIndex
CREATE INDEX "MonthlyJob_batch_idx" ON "MonthlyJob"("batch");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DaySheetEntry" ADD CONSTRAINT "DaySheetEntry_given_by_fkey" FOREIGN KEY ("given_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyJob" ADD CONSTRAINT "MonthlyJob_given_by_fkey" FOREIGN KEY ("given_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalReturn" ADD CONSTRAINT "ApprovalReturn_returned_by_fkey" FOREIGN KEY ("returned_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalReturn" ADD CONSTRAINT "ApprovalReturn_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every place in Bangalore is Base City for the Bangalore branch, and every place in Vijayawada for that
-- one. A place given to another branch by hand stays. Its name counts only when its district is not known
-- or is the city's. Same rule as utils/branch-city.ts.
CREATE TEMP TABLE "city_place" AS
SELECT a."id" AS "area_id", b."id" AS "branch_id"
FROM "Area" a
CROSS JOIN "Branch" b
JOIN (VALUES
  ('BLR', 'bangalore|bengaluru', 'bangalore|bengaluru'),
  ('VJA', 'vijayawada|vijaywada', 'vijayawada|vijaywada|ntr|krishna')
) AS c("code", "city", "districts") ON c."code" = b."code"
WHERE trim(coalesce(a."district", '')) ~* ('^(' || c."city" || ')( urban)?$')
  OR (trim(coalesce(a."district", '')) ~* ('^((' || c."districts" || ')( urban)?)?$')
    AND a."name" ~* ('\m(' || c."city" || ')\M') AND a."name" !~* '\m(rural|road|rd|route|highway|bypass)\M');

UPDATE "Area" a
SET "base_branch_id" = p."branch_id", "needs_confirmation" = false, "updated_at" = now()
FROM "city_place" p
WHERE p."area_id" = a."id"
  AND (a."base_branch_id" IS NULL OR a."base_branch_id" = (SELECT "id" FROM "Branch" WHERE "is_default" LIMIT 1));

-- Field jobs already made there by that branch's own team are in Base City too.
UPDATE "WorkJob" j
SET "locality" = 'LOCAL'
FROM "city_place" p
JOIN "Area" a ON a."id" = p."area_id" AND a."base_branch_id" = p."branch_id"
WHERE j."area_id" = p."area_id" AND j."branch_id" = p."branch_id" AND j."locality" = 'NON_LOCAL';

DROP TABLE "city_place";
