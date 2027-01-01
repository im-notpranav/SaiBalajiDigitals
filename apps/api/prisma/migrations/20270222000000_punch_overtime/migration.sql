-- Overtime worked out from the punches, also for people without a CRM account (owner, 2027-01-01).

-- AlterTable
ALTER TABLE "OvertimeEntry" ALTER COLUMN "user_id" DROP NOT NULL,
ADD COLUMN     "number" TEXT,
ADD COLUMN     "branch_id" INTEGER,
ADD COLUMN     "from_punches" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "OvertimeEntry_number_work_date_idx" ON "OvertimeEntry"("number", "work_date");

-- One person, by account or by machine number. Only the punches know someone without an account.
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_person_check" CHECK (("user_id" IS NULL) <> ("number" IS NULL) AND ("number" IS NULL OR "from_punches"));

-- The timer may run twice; a day's punches make one entry.
CREATE UNIQUE INDEX "OvertimeEntry_from_punches_key" ON "OvertimeEntry" ("work_date", COALESCE('u' || "user_id", "number")) WHERE "from_punches";
