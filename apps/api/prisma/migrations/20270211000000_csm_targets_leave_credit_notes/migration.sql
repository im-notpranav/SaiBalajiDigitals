-- Owner, 2026-12-30: credit notes on a bill, the invoice second copy and GRN, CSM targets and
-- incentive, client visits, no-uniform days, and CSM leave with a second CSM as cover.

-- CreateEnum
CREATE TYPE "CreditNoteKind" AS ENUM ('REBILL', 'REDUCE');

-- CreateEnum
CREATE TYPE "CreditNoteStatus" AS ENUM ('REQUESTED', 'APPROVED', 'ISSUED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CsmLeaveStatus" AS ENUM ('WITH_COVER', 'COVER_REFUSED', 'WITH_ADMIN', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CsmDayKind" AS ENUM ('NO_UNIFORM', 'VISIT');

-- CreateEnum
CREATE TYPE "CsmDayStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Branch" ADD COLUMN     "office_lat" DOUBLE PRECISION,
ADD COLUMN     "office_lng" DOUBLE PRECISION,
ADD COLUMN     "office_radius_m" INTEGER NOT NULL DEFAULT 300;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "credit_amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "credit_tax" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "grn_needed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "grn_no" TEXT,
ADD COLUMN     "grn_received_on" DATE,
ADD COLUMN     "rebill_amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "second_copy_on" DATE;

-- AlterTable
ALTER TABLE "Attendance" ADD COLUMN     "away" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "visit_id" INTEGER;

-- AlterTable
ALTER TABLE "DaySheetEntry" ADD COLUMN     "csm_leave_id" INTEGER,
ADD COLUMN     "remind_again_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CreditNote" (
    "id" SERIAL NOT NULL,
    "invoice_id" INTEGER NOT NULL,
    "kind" "CreditNoteKind" NOT NULL,
    "status" "CreditNoteStatus" NOT NULL DEFAULT 'REQUESTED',
    "amount" DECIMAL(10,2) NOT NULL,
    "tax_amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "asked_by" INTEGER,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "note_no" TEXT,
    "issued_on" DATE,
    "issued_by" INTEGER,
    "issued_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CsmTarget" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "from_month" DATE NOT NULL,
    "salary" DECIMAL(12,2) NOT NULL,
    "multiplier" DECIMAL(6,2) NOT NULL DEFAULT 75,
    "target" DECIMAL(14,2) NOT NULL,
    "set_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CsmTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CsmIncentive" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "month" DATE NOT NULL,
    "eligible" BOOLEAN NOT NULL,
    "reason" TEXT,
    "target" DECIMAL(14,2) NOT NULL,
    "achieved" DECIMAL(14,2) NOT NULL,
    "slabs" JSONB NOT NULL,
    "calculated" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_on" DATE,
    "waived" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "waive_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CsmIncentive_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CsmRecovery" (
    "id" SERIAL NOT NULL,
    "from_id" INTEGER NOT NULL,
    "in_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "CsmRecovery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CsmPastMonth" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "user_id" INTEGER,
    "month" DATE NOT NULL,
    "target" DECIMAL(14,2) NOT NULL,
    "billed" DECIMAL(14,2) NOT NULL,
    "incentive" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paid" DECIMAL(12,2),
    "remarks" TEXT,

    CONSTRAINT "CsmPastMonth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CsmLeave" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "status" "CsmLeaveStatus" NOT NULL DEFAULT 'WITH_COVER',
    "cover_id" INTEGER,
    "accepted_at" TIMESTAMP(3),
    "cover_note" TEXT,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CsmLeave_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CsmDayRequest" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" "CsmDayKind" NOT NULL,
    "day" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "client_name" TEXT,
    "area" TEXT,
    "status" "CsmDayStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CsmDayRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CreditNote_invoice_id_idx" ON "CreditNote"("invoice_id");

-- CreateIndex
CREATE INDEX "CreditNote_status_idx" ON "CreditNote"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CsmTarget_user_id_from_month_key" ON "CsmTarget"("user_id", "from_month");

-- CreateIndex
CREATE UNIQUE INDEX "CsmIncentive_user_id_month_key" ON "CsmIncentive"("user_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "CsmRecovery_from_id_in_id_key" ON "CsmRecovery"("from_id", "in_id");

-- CreateIndex
CREATE INDEX "CsmPastMonth_month_idx" ON "CsmPastMonth"("month");

-- CreateIndex
CREATE UNIQUE INDEX "CsmPastMonth_name_month_key" ON "CsmPastMonth"("name", "month");

-- CreateIndex
CREATE INDEX "CsmLeave_user_id_from_date_idx" ON "CsmLeave"("user_id", "from_date");

-- CreateIndex
CREATE INDEX "CsmLeave_cover_id_from_date_idx" ON "CsmLeave"("cover_id", "from_date");

-- CreateIndex
CREATE INDEX "CsmLeave_status_idx" ON "CsmLeave"("status");

-- CreateIndex
CREATE INDEX "CsmDayRequest_user_id_day_idx" ON "CsmDayRequest"("user_id", "day");

-- CreateIndex
CREATE INDEX "CsmDayRequest_status_idx" ON "CsmDayRequest"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Attendance_visit_id_key" ON "Attendance"("visit_id");

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "CsmDayRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DaySheetEntry" ADD CONSTRAINT "DaySheetEntry_csm_leave_id_fkey" FOREIGN KEY ("csm_leave_id") REFERENCES "CsmLeave"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_asked_by_fkey" FOREIGN KEY ("asked_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmTarget" ADD CONSTRAINT "CsmTarget_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmTarget" ADD CONSTRAINT "CsmTarget_set_by_fkey" FOREIGN KEY ("set_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmIncentive" ADD CONSTRAINT "CsmIncentive_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmIncentive" ADD CONSTRAINT "CsmIncentive_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmRecovery" ADD CONSTRAINT "CsmRecovery_from_id_fkey" FOREIGN KEY ("from_id") REFERENCES "CsmIncentive"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmRecovery" ADD CONSTRAINT "CsmRecovery_in_id_fkey" FOREIGN KEY ("in_id") REFERENCES "CsmIncentive"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmPastMonth" ADD CONSTRAINT "CsmPastMonth_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmLeave" ADD CONSTRAINT "CsmLeave_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmLeave" ADD CONSTRAINT "CsmLeave_cover_id_fkey" FOREIGN KEY ("cover_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmLeave" ADD CONSTRAINT "CsmLeave_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmDayRequest" ADD CONSTRAINT "CsmDayRequest_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CsmDayRequest" ADD CONSTRAINT "CsmDayRequest_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Rules the schema cannot express.
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_amount_check" CHECK ("amount" > 0 AND "tax_amount" >= 0);
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_issued_check" CHECK ("status" <> 'ISSUED' OR ("note_no" IS NOT NULL AND "issued_on" IS NOT NULL));
CREATE UNIQUE INDEX "CreditNote_note_no_key" ON "CreditNote" (lower("note_no")) WHERE "status" = 'ISSUED';
-- What is credited never passes the bill.
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_credit_check"
    CHECK ("credit_amount" >= 0 AND "credit_amount" <= "bill_amount" AND "credit_tax" >= 0 AND "credit_tax" <= "tax_amount"
           AND "rebill_amount" >= 0 AND "rebill_amount" <= "credit_amount");
ALTER TABLE "CsmTarget" ADD CONSTRAINT "CsmTarget_figures_check" CHECK ("salary" >= 0 AND "multiplier" > 0 AND "target" > 0 AND EXTRACT(DAY FROM "from_month") = 1);
ALTER TABLE "CsmIncentive" ADD CONSTRAINT "CsmIncentive_figures_check" CHECK ("amount" >= 0 AND "calculated" >= 0 AND "waived" >= 0 AND EXTRACT(DAY FROM "month") = 1);
ALTER TABLE "CsmRecovery" ADD CONSTRAINT "CsmRecovery_amount_check" CHECK ("amount" > 0 AND "from_id" <> "in_id");
ALTER TABLE "CsmPastMonth" ADD CONSTRAINT "CsmPastMonth_month_check" CHECK (EXTRACT(DAY FROM "month") = 1);
ALTER TABLE "CsmLeave" ADD CONSTRAINT "CsmLeave_dates_check" CHECK ("to_date" >= "from_date");
ALTER TABLE "CsmLeave" ADD CONSTRAINT "CsmLeave_cover_check" CHECK ("cover_id" IS NULL OR "cover_id" <> "user_id");
-- One leave at a time for a person.
ALTER TABLE "CsmLeave" ADD CONSTRAINT "CsmLeave_no_overlap"
    EXCLUDE USING gist ("user_id" WITH =, daterange("from_date", "to_date", '[]') WITH &&) WHERE ("status" NOT IN ('REJECTED', 'CANCELLED'));
CREATE UNIQUE INDEX "CsmDayRequest_one_no_uniform_key" ON "CsmDayRequest" ("user_id", "day") WHERE "kind" = 'NO_UNIFORM' AND "status" IN ('PENDING', 'APPROVED');

CREATE TRIGGER trg_credit_note_audit AFTER UPDATE OR DELETE ON "CreditNote" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_csm_incentive_audit AFTER UPDATE OR DELETE ON "CsmIncentive" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_csm_leave_audit AFTER UPDATE OR DELETE ON "CsmLeave" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_csm_day_request_audit AFTER UPDATE OR DELETE ON "CsmDayRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
