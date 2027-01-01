-- Payroll (owner, 2026-12-30): salaries, advances, loans and payslips. The days come from attendance
-- (owner, 2027-01-01), so it keeps no punches or marks of its own. Only adds tables.
-- CreateEnum
CREATE TYPE "SalaryAdvanceStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'PAID');

-- CreateEnum
CREATE TYPE "LoanEntryKind" AS ENUM ('GIVEN', 'CUT', 'REPAID', 'ADVANCE_LEFT');

-- CreateEnum
CREATE TYPE "PayrollStatus" AS ENUM ('REVIEW', 'APPROVED');

-- CreateTable
CREATE TABLE "PayProfile" (
    "user_id" INTEGER NOT NULL,
    "on_payroll" BOOLEAN NOT NULL DEFAULT true,
    "joined_on" DATE,
    "left_on" DATE,
    "ot_rate" DECIMAL(8,2),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayProfile_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "SalaryRate" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "from_month" DATE NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "set_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalaryRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryAdvance" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "SalaryAdvanceStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "bank_id" INTEGER,
    "paid_at" TIMESTAMP(3),
    "paid_by" INTEGER,
    "reference" TEXT,
    "payslip_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalaryAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoanEntry" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" "LoanEntryKind" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "day" DATE NOT NULL,
    "note" TEXT,
    "bank_id" INTEGER,
    "payslip_id" INTEGER,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoanEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayAdjustment" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "month" DATE NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayMessage" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "month" DATE NOT NULL,
    "sender_id" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollMonth" (
    "month" DATE NOT NULL,
    "status" "PayrollStatus" NOT NULL,
    "sent_by" INTEGER,
    "sent_at" TIMESTAMP(3),
    "approved_by" INTEGER,
    "approved_at" TIMESTAMP(3),

    CONSTRAINT "PayrollMonth_pkey" PRIMARY KEY ("month")
);

-- CreateTable
CREATE TABLE "Payslip" (
    "id" SERIAL NOT NULL,
    "month" DATE NOT NULL,
    "user_id" INTEGER NOT NULL,
    "line" JSONB NOT NULL,
    "net" DECIMAL(10,2) NOT NULL,
    "bank_id" INTEGER,
    "paid_at" TIMESTAMP(3),
    "paid_by" INTEGER,
    "reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payslip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SalaryRate_user_id_from_month_key" ON "SalaryRate"("user_id", "from_month");

-- CreateIndex
CREATE INDEX "SalaryAdvance_user_id_status_idx" ON "SalaryAdvance"("user_id", "status");

-- CreateIndex
CREATE INDEX "SalaryAdvance_status_idx" ON "SalaryAdvance"("status");

-- CreateIndex
CREATE INDEX "LoanEntry_user_id_day_idx" ON "LoanEntry"("user_id", "day");

-- CreateIndex
CREATE INDEX "PayAdjustment_month_user_id_idx" ON "PayAdjustment"("month", "user_id");

-- CreateIndex
CREATE INDEX "PayMessage_month_user_id_idx" ON "PayMessage"("month", "user_id");

-- CreateIndex
CREATE INDEX "Payslip_user_id_idx" ON "Payslip"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "Payslip_month_user_id_key" ON "Payslip"("month", "user_id");

-- AddForeignKey
ALTER TABLE "PayProfile" ADD CONSTRAINT "PayProfile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryRate" ADD CONSTRAINT "SalaryRate_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryAdvance" ADD CONSTRAINT "SalaryAdvance_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryAdvance" ADD CONSTRAINT "SalaryAdvance_bank_id_fkey" FOREIGN KEY ("bank_id") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryAdvance" ADD CONSTRAINT "SalaryAdvance_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "Payslip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanEntry" ADD CONSTRAINT "LoanEntry_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanEntry" ADD CONSTRAINT "LoanEntry_bank_id_fkey" FOREIGN KEY ("bank_id") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanEntry" ADD CONSTRAINT "LoanEntry_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "Payslip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayAdjustment" ADD CONSTRAINT "PayAdjustment_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayMessage" ADD CONSTRAINT "PayMessage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayMessage" ADD CONSTRAINT "PayMessage_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payslip" ADD CONSTRAINT "Payslip_month_fkey" FOREIGN KEY ("month") REFERENCES "PayrollMonth"("month") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payslip" ADD CONSTRAINT "Payslip_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payslip" ADD CONSTRAINT "Payslip_bank_id_fkey" FOREIGN KEY ("bank_id") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Who changed what, as for every other table with money or attendance.
CREATE TRIGGER trg_salary_rate_audit AFTER UPDATE OR DELETE ON "SalaryRate" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_salary_advance_audit AFTER UPDATE OR DELETE ON "SalaryAdvance" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_loan_entry_audit AFTER UPDATE OR DELETE ON "LoanEntry" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_pay_adjustment_audit AFTER UPDATE OR DELETE ON "PayAdjustment" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_payslip_audit AFTER UPDATE OR DELETE ON "Payslip" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
