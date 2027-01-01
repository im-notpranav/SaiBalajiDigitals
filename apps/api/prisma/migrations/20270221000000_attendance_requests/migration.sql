-- Corrections of a day, and leave of office staff, approved by the Admin (owner, 2027-01-01).

-- CreateEnum
CREATE TYPE "AttendanceRequestKind" AS ENUM ('TIMES', 'FULL_DAY', 'LEAVE');

-- CreateEnum
CREATE TYPE "AttendanceRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "AttendanceRequest" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER,
    "number" TEXT,
    "kind" "AttendanceRequestKind" NOT NULL,
    "day" DATE NOT NULL,
    "to_day" DATE NOT NULL,
    "in_at" TIMESTAMP(3),
    "out_at" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "status" "AttendanceRequestStatus" NOT NULL DEFAULT 'PENDING',
    "asked_by" INTEGER,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AttendanceRequest_user_id_day_idx" ON "AttendanceRequest"("user_id", "day");

-- CreateIndex
CREATE INDEX "AttendanceRequest_number_day_idx" ON "AttendanceRequest"("number", "day");

-- CreateIndex
CREATE INDEX "AttendanceRequest_status_idx" ON "AttendanceRequest"("status");

-- AddForeignKey
ALTER TABLE "AttendanceRequest" ADD CONSTRAINT "AttendanceRequest_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceRequest" ADD CONSTRAINT "AttendanceRequest_asked_by_fkey" FOREIGN KEY ("asked_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceRequest" ADD CONSTRAINT "AttendanceRequest_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One person, by account or by machine number, and never a leave that ends before it begins.
ALTER TABLE "AttendanceRequest" ADD CONSTRAINT "AttendanceRequest_person_check" CHECK (("user_id" IS NULL) <> ("number" IS NULL) AND "to_day" >= "day");

-- Kept in the audit log like the other requests.
CREATE TRIGGER trg_attendance_request_audit AFTER UPDATE OR DELETE ON "AttendanceRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
