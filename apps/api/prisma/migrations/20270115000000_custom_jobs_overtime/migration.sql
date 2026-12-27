-- Custom jobs, overtime by login and logout, and public holidays (owner, 2026-12-27).

ALTER TABLE "WorkJob" ADD COLUMN "custom_name" TEXT;

CREATE TYPE "CustomJobStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TABLE "CustomJobRequest" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "area_id" INTEGER NOT NULL,
    "work_details" TEXT,
    "work_date" DATE NOT NULL,
    "status" "CustomJobStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "work_job_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomJobRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CustomJobRequest_work_job_id_key" ON "CustomJobRequest"("work_job_id");
CREATE INDEX "CustomJobRequest_user_id_created_at_idx" ON "CustomJobRequest"("user_id", "created_at");
CREATE INDEX "CustomJobRequest_status_idx" ON "CustomJobRequest"("status");
ALTER TABLE "CustomJobRequest" ADD CONSTRAINT "CustomJobRequest_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CustomJobRequest" ADD CONSTRAINT "CustomJobRequest_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "Area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomJobRequest" ADD CONSTRAINT "CustomJobRequest_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CustomJobRequest" ADD CONSTRAINT "CustomJobRequest_work_job_id_fkey" FOREIGN KEY ("work_job_id") REFERENCES "WorkJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "PublicHoliday" (
    "id" SERIAL NOT NULL,
    "day" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PublicHoliday_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PublicHoliday_day_key" ON "PublicHoliday"("day");

CREATE TYPE "AttendanceKind" AS ENUM ('DUTY', 'OVERTIME');
ALTER TABLE "Attendance"
    ADD COLUMN "kind" "AttendanceKind" NOT NULL DEFAULT 'DUTY',
    ADD COLUMN "day_off" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "in_details" TEXT,
    ADD COLUMN "out_details" TEXT;

ALTER TABLE "OvertimeEntry"
    ADD COLUMN "attendance_id" INTEGER,
    ADD COLUMN "missed_logout" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "edited_by" INTEGER,
    ADD COLUMN "edited_at" TIMESTAMP(3),
    ADD COLUMN "edit_reason" TEXT;
CREATE UNIQUE INDEX "OvertimeEntry_attendance_id_key" ON "OvertimeEntry"("attendance_id");
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_attendance_id_fkey" FOREIGN KEY ("attendance_id") REFERENCES "Attendance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_edited_by_fkey" FOREIGN KEY ("edited_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TRIGGER trg_custom_job_request_audit AFTER UPDATE OR DELETE ON "CustomJobRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_public_holiday_audit AFTER UPDATE OR DELETE ON "PublicHoliday" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
