-- Change list 2026-12-22: order payments kept apart from bills, bill requests to the CSM, company
-- banks, expenses on a payment, HSN codes and standard rates, field attendance, design folders,
-- and drafts of uploaded sheets.

CREATE TYPE "BillRequestStatus" AS ENUM ('REQUESTED', 'SUBMITTED', 'RETURNED', 'CONFIRMED', 'CANCELLED');
CREATE TYPE "BankAccountStatus" AS ENUM ('PENDING', 'ACTIVE', 'REJECTED', 'ARCHIVED');
CREATE TYPE "AttendanceStatus" AS ENUM ('OPEN', 'DONE', 'NO_LOGOUT');
CREATE TYPE "UploadDraftKind" AS ENUM ('ORDER', 'RATE_CARD');
CREATE TYPE "UploadDraftStatus" AS ENUM ('WAITING', 'READY', 'NEEDS_FIX', 'CREATED', 'CANCELLED');
ALTER TYPE "Role" ADD VALUE 'DESIGNER';
ALTER TYPE "PaymentAction" ADD VALUE 'EXPENSE_SENT';
ALTER TYPE "PaymentAction" ADD VALUE 'EXPENSE_ACCEPTED';
ALTER TYPE "PaymentAction" ADD VALUE 'EXPENSE_RETURNED';

ALTER TABLE "Order" ADD COLUMN "design_path" TEXT,
ADD COLUMN "design_set_at" TIMESTAMP(3),
ADD COLUMN "design_set_by" INTEGER;

ALTER TABLE "OrderItem" ADD COLUMN "machine_assigned_at" TIMESTAMP(3);

ALTER TABLE "Media" ADD COLUMN "hsn_code" TEXT,
ADD COLUMN "rate_varies" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "standard_rate" DECIMAL(10,2);

ALTER TABLE "PaymentRequest" ADD COLUMN "balance_note" TEXT,
ADD COLUMN "bank_id" INTEGER,
ADD COLUMN "expense_accepted_at" TIMESTAMP(3),
ADD COLUMN "expense_accepted_by" INTEGER,
ADD COLUMN "expense_amount" DECIMAL(10,2),
ADD COLUMN "expense_note" TEXT,
ADD COLUMN "expense_sent_at" TIMESTAMP(3);

CREATE TABLE "OrderPayment" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "paid_on" TIMESTAMP(3) NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "recorded_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrderPayment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BillRequest" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "status" "BillRequestStatus" NOT NULL DEFAULT 'REQUESTED',
    "csm_id" INTEGER,
    "asked_by" INTEGER,
    "asked_note" TEXT,
    "invoice_no" TEXT,
    "bill_amount" DECIMAL(10,2),
    "billing_date" TIMESTAMP(3),
    "store_ids" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "submitted_at" TIMESTAMP(3),
    "return_reason" TEXT,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "invoice_id" INTEGER,
    "file_name" TEXT,
    "file_mime" TEXT,
    "file_size" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BillRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BillRequestFile" (
    "request_id" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    CONSTRAINT "BillRequestFile_pkey" PRIMARY KEY ("request_id")
);

CREATE TABLE "BankAccount" (
    "id" SERIAL NOT NULL,
    "short_name" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "ifsc" TEXT NOT NULL,
    "status" "BankAccountStatus" NOT NULL DEFAULT 'PENDING',
    "created_by" INTEGER,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Attendance" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "status" "AttendanceStatus" NOT NULL DEFAULT 'OPEN',
    "in_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "in_lat" DOUBLE PRECISION NOT NULL,
    "in_lng" DOUBLE PRECISION NOT NULL,
    "in_accuracy_m" DOUBLE PRECISION,
    "in_address" TEXT,
    "out_at" TIMESTAMP(3),
    "out_lat" DOUBLE PRECISION,
    "out_lng" DOUBLE PRECISION,
    "out_accuracy_m" DOUBLE PRECISION,
    "out_address" TEXT,
    "minutes" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by" INTEGER,
    "review_note" TEXT,
    "out_corrected" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AttendancePhoto" (
    "id" SERIAL NOT NULL,
    "attendance_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AttendancePhoto_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UploadDraft" (
    "id" SERIAL NOT NULL,
    "kind" "UploadDraftKind" NOT NULL,
    "status" "UploadDraftStatus" NOT NULL DEFAULT 'WAITING',
    "title" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "original" JSONB NOT NULL,
    "missing" JSONB NOT NULL DEFAULT '[]',
    "auto_create" BOOLEAN NOT NULL DEFAULT true,
    "owner_id" INTEGER NOT NULL,
    "owner_role" TEXT NOT NULL,
    "file_name" TEXT,
    "problem" TEXT,
    "creating_at" TIMESTAMP(3),
    "order_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UploadDraft_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderPayment_order_id_idx" ON "OrderPayment"("order_id");
CREATE INDEX "OrderPayment_paid_on_idx" ON "OrderPayment"("paid_on");
CREATE UNIQUE INDEX "BillRequest_invoice_id_key" ON "BillRequest"("invoice_id");
CREATE INDEX "BillRequest_order_id_idx" ON "BillRequest"("order_id");
CREATE INDEX "BillRequest_csm_id_status_idx" ON "BillRequest"("csm_id", "status");
CREATE INDEX "BillRequest_status_idx" ON "BillRequest"("status");
CREATE INDEX "BankAccount_status_idx" ON "BankAccount"("status");
CREATE INDEX "Attendance_user_id_day_idx" ON "Attendance"("user_id", "day");
CREATE INDEX "Attendance_day_idx" ON "Attendance"("day");
CREATE INDEX "Attendance_status_idx" ON "Attendance"("status");
CREATE UNIQUE INDEX "AttendancePhoto_attendance_id_kind_key" ON "AttendancePhoto"("attendance_id", "kind");
CREATE UNIQUE INDEX "UploadDraft_order_id_key" ON "UploadDraft"("order_id");
CREATE INDEX "UploadDraft_owner_id_status_idx" ON "UploadDraft"("owner_id", "status");
CREATE INDEX "UploadDraft_status_idx" ON "UploadDraft"("status");

ALTER TABLE "Order" ADD CONSTRAINT "Order_design_set_by_fkey" FOREIGN KEY ("design_set_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrderPayment" ADD CONSTRAINT "OrderPayment_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderPayment" ADD CONSTRAINT "OrderPayment_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillRequest" ADD CONSTRAINT "BillRequest_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BillRequest" ADD CONSTRAINT "BillRequest_csm_id_fkey" FOREIGN KEY ("csm_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillRequest" ADD CONSTRAINT "BillRequest_asked_by_fkey" FOREIGN KEY ("asked_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillRequest" ADD CONSTRAINT "BillRequest_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillRequestFile" ADD CONSTRAINT "BillRequestFile_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "BillRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AttendancePhoto" ADD CONSTRAINT "AttendancePhoto_attendance_id_fkey" FOREIGN KEY ("attendance_id") REFERENCES "Attendance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UploadDraft" ADD CONSTRAINT "UploadDraft_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UploadDraft" ADD CONSTRAINT "UploadDraft_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_bank_id_fkey" FOREIGN KEY ("bank_id") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_expense_accepted_by_fkey" FOREIGN KEY ("expense_accepted_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rules the schema file cannot express. Also in tests/api/db-extras.sql.
ALTER TABLE "OrderPayment" ADD CONSTRAINT "OrderPayment_amount_check" CHECK ("amount" <> 0);
ALTER TABLE "Media" ADD CONSTRAINT "Media_hsn_check" CHECK ("hsn_code" IS NULL OR "hsn_code" ~ '^[0-9]{8}$');
ALTER TABLE "Media" ADD CONSTRAINT "Media_standard_rate_check" CHECK ("standard_rate" IS NULL OR "standard_rate" > 0);
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_expense_check" CHECK ("expense_amount" IS NULL OR "expense_amount" >= 0);
ALTER TABLE "AttendancePhoto" ADD CONSTRAINT "AttendancePhoto_kind_check" CHECK ("kind" IN ('IN', 'OUT'));
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_out_check" CHECK ("out_at" IS NULL OR "out_at" >= "in_at");
CREATE UNIQUE INDEX "BankAccount_short_name_live_key" ON "BankAccount" (lower("short_name")) WHERE "status" IN ('PENDING', 'ACTIVE');
CREATE UNIQUE INDEX "BillRequest_one_open_key" ON "BillRequest" ("order_id") WHERE "status" IN ('REQUESTED', 'SUBMITTED', 'RETURNED');
CREATE UNIQUE INDEX "Attendance_one_open_key" ON "Attendance" ("user_id") WHERE "status" = 'OPEN';

CREATE TRIGGER trg_order_payment_audit AFTER UPDATE OR DELETE ON "OrderPayment" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_bill_request_audit AFTER UPDATE OR DELETE ON "BillRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_bank_account_audit AFTER UPDATE OR DELETE ON "BankAccount" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_attendance_audit AFTER UPDATE OR DELETE ON "Attendance" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- A line's machine is stamped with the time it was given, whichever path sets it.
CREATE OR REPLACE FUNCTION order_item_default_machine() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.machine_id IS NULL)
     OR (TG_OP = 'UPDATE' AND NEW.media IS DISTINCT FROM OLD.media AND NEW.machine_id IS NOT DISTINCT FROM OLD.machine_id) THEN
    SELECT m.default_machine_id INTO NEW.machine_id
      FROM "Media" m WHERE lower(m.name) = lower(NEW.media) LIMIT 1;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE COALESCE(NEW.machine_assigned_at, now() AT TIME ZONE 'UTC') END;
  ELSIF NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE now() AT TIME ZONE 'UTC' END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Lines already on a machine: the closest time on record is when their order was made. The audit
-- trigger is off for this one statement, so it does not log every line as an edit.
ALTER TABLE "OrderItem" DISABLE TRIGGER USER;
UPDATE "OrderItem" i SET "machine_assigned_at" = o."created_at"
  FROM "Order" o WHERE o."id" = i."order_id" AND i."machine_id" IS NOT NULL;
ALTER TABLE "OrderItem" ENABLE TRIGGER USER;

DROP TRIGGER IF EXISTS order_item_default_machine ON "OrderItem";
CREATE TRIGGER order_item_default_machine
  BEFORE INSERT OR UPDATE OF media, machine_id ON "OrderItem"
  FOR EACH ROW EXECUTE FUNCTION order_item_default_machine();

-- Every payment already recorded on a bill becomes a row in the order's payments.
INSERT INTO "OrderPayment" ("order_id", "amount", "paid_on", "note", "recorded_by", "created_at")
SELECT i."order_id", i."amount_received", COALESCE(i."payment_received_at", i."updated_at"),
       'Recorded on bill ' || i."invoice_no", i."payment_received_by", COALESCE(i."payment_received_at", i."updated_at")
  FROM "Invoice" i
 WHERE i."amount_received" IS NOT NULL AND i."amount_received" <> 0;

-- Transportation is charged job by job, so it has no place on a rate card.
UPDATE "Media" SET "rate_varies" = true WHERE "name" ILIKE '%transport%';
UPDATE "RateCard" r SET "status" = 'REPLACED', "replaced_at" = CURRENT_TIMESTAMP
  FROM "Media" m WHERE m."id" = r."media_id" AND m."rate_varies" AND r."status" = 'ACTIVE';
UPDATE "RateCard" r SET "status" = 'REJECTED', "decided_at" = CURRENT_TIMESTAMP, "decision_note" = 'This rate varies by job, so it is not kept on a rate card.'
  FROM "Media" m WHERE m."id" = r."media_id" AND m."rate_varies" AND r."status" = 'PENDING';
