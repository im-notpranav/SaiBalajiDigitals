-- Database rules that schema.prisma cannot express, applied to the test database after
-- `prisma db push`. Copied from the migrations named on each block; keep them in step when a
-- migration adds or changes one. (The migration history itself cannot be replayed onto an
-- empty database: "Notification" and "EmailRecipient" were created by `db push`, never by a
-- migration.)

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 20260726170000_audit_log_fix
CREATE OR REPLACE FUNCTION fn_audit_row() RETURNS TRIGGER AS $$
DECLARE v_user_id INTEGER;
DECLARE v_user_name TEXT;
BEGIN
  -- The FY archive removal logs one summary row instead (migration 20261217000000).
  IF current_setting('app.skip_audit', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_user_id := NULLIF(current_setting('app.current_user_id', true), '')::INTEGER;
  IF v_user_id IS NOT NULL THEN
    SELECT name INTO v_user_name FROM "User" WHERE id = v_user_id;
  END IF;
  IF (TG_OP = 'UPDATE') THEN
    INSERT INTO "AuditLog"("table_name", "record_id", "action", "changed_by", "user_name", "old_data", "new_data")
    VALUES (TG_TABLE_NAME, OLD.id, 'UPDATE', v_user_id, v_user_name, to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  ELSIF (TG_OP = 'DELETE') THEN
    INSERT INTO "AuditLog"("table_name", "record_id", "action", "changed_by", "user_name", "old_data", "new_data")
    VALUES (TG_TABLE_NAME, OLD.id, 'DELETE', v_user_id, v_user_name, to_jsonb(OLD), NULL);
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Audit triggers: 20260904000200, 20260904000000, 20261020000000, 20261021000000,
-- 20261022000000, 20261024000000, 20261025000000, 20261028000000
CREATE TRIGGER trg_order_audit AFTER UPDATE OR DELETE ON "Order" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_order_item_audit AFTER UPDATE OR DELETE ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_order_store_audit AFTER UPDATE OR DELETE ON "OrderStore" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_invoice_audit AFTER UPDATE OR DELETE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_csm_code_audit AFTER UPDATE OR DELETE ON "CsmCode" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_area_audit AFTER UPDATE OR DELETE ON "Area" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_vehicle_audit AFTER UPDATE OR DELETE ON "Vehicle" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE UNIQUE INDEX "FuelCard_short_name_lower_key" ON "FuelCard" (lower("short_name"));
CREATE TRIGGER trg_fuel_card_audit AFTER UPDATE OR DELETE ON "FuelCard" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_vehicle_fuel_card_audit AFTER UPDATE OR DELETE ON "VehicleFuelCard" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_work_job_audit AFTER UPDATE OR DELETE ON "WorkJob" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_work_job_member_audit AFTER UPDATE OR DELETE ON "WorkJobMember" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_leave_record_audit AFTER UPDATE OR DELETE ON "LeaveRecord" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_overtime_entry_audit AFTER UPDATE OR DELETE ON "OvertimeEntry" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_payment_request_audit AFTER UPDATE OR DELETE ON "PaymentRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_payment_attachment_audit AFTER UPDATE OR DELETE ON "PaymentAttachment" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_custom_job_request_audit AFTER UPDATE OR DELETE ON "CustomJobRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_public_holiday_audit AFTER UPDATE OR DELETE ON "PublicHoliday" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_app_setting_audit AFTER UPDATE OR DELETE ON "AppSetting" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_order_adjustment_audit AFTER UPDATE OR DELETE ON "OrderAdjustment" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- 20261111000000_audit_user_table: audit User, redacting the password hash; skip login-only updates.
CREATE OR REPLACE FUNCTION fn_audit_user_row() RETURNS TRIGGER AS $$
DECLARE v_user_id INTEGER;
DECLARE v_user_name TEXT;
BEGIN
  v_user_id := NULLIF(current_setting('app.current_user_id', true), '')::INTEGER;
  IF v_user_id IS NOT NULL THEN
    SELECT name INTO v_user_name FROM "User" WHERE id = v_user_id;
  END IF;
  IF (TG_OP = 'UPDATE') THEN
    INSERT INTO "AuditLog"("table_name", "record_id", "action", "changed_by", "user_name", "old_data", "new_data")
    VALUES (TG_TABLE_NAME, OLD.id, 'UPDATE', v_user_id, v_user_name, to_jsonb(OLD) - 'password', to_jsonb(NEW) - 'password');
    RETURN NEW;
  ELSIF (TG_OP = 'DELETE') THEN
    INSERT INTO "AuditLog"("table_name", "record_id", "action", "changed_by", "user_name", "old_data", "new_data")
    VALUES (TG_TABLE_NAME, OLD.id, 'DELETE', v_user_id, v_user_name, to_jsonb(OLD) - 'password', NULL);
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_user_audit_update AFTER UPDATE ON "User" FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.is_active IS DISTINCT FROM NEW.is_active
    OR OLD.is_super_admin IS DISTINCT FROM NEW.is_super_admin OR OLD.username IS DISTINCT FROM NEW.username
    OR OLD.password IS DISTINCT FROM NEW.password)
  EXECUTE FUNCTION fn_audit_user_row();
CREATE TRIGGER trg_user_audit_delete AFTER DELETE ON "User" FOR EACH ROW EXECUTE FUNCTION fn_audit_user_row();

-- 20261021000000_add_work_jobs
ALTER TABLE "WorkJob" ADD CONSTRAINT "WorkJob_dates_check" CHECK ("end_date" >= "start_date");
ALTER TABLE "WorkJobMember" ADD CONSTRAINT "WorkJobMember_dates_check" CHECK ("end_date" >= "start_date");
ALTER TABLE "WorkJobMember" ADD CONSTRAINT "WorkJobMember_slot_role_check"
    CHECK ("slot_role" IN ('PASTER', 'HELPER', 'DRIVER'));
ALTER TABLE "WorkJobMember" ADD CONSTRAINT "WorkJobMember_no_overlap"
    EXCLUDE USING gist ("user_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&)
    WHERE ("blocks_calendar");

-- 20261022000000_add_leave_and_overtime, 20261030000000_leave_requests
ALTER TABLE "LeaveRecord" ADD CONSTRAINT "LeaveRecord_dates_check" CHECK ("to_date" >= "from_date");
ALTER TABLE "LeaveRecord" ADD CONSTRAINT "LeaveRecord_no_overlap"
    EXCLUDE USING gist ("user_id" WITH =, daterange("from_date", "to_date", '[]') WITH &&)
    WHERE ("cancelled_at" IS NULL AND "status" <> 'REJECTED');
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_minutes_check" CHECK ("minutes" > 0 AND "minutes" < 1440);
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_times_check"
    CHECK ("start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_no_overlap"
    EXCLUDE USING gist ("user_id" WITH =, int4range("start_minute", "start_minute" + "minutes") WITH &&)
    WHERE ("status" <> 'REJECTED');
-- 20270222000000_punch_overtime
ALTER TABLE "OvertimeEntry" ADD CONSTRAINT "OvertimeEntry_person_check" CHECK (("user_id" IS NULL) <> ("number" IS NULL) AND ("number" IS NULL OR "from_punches"));
CREATE UNIQUE INDEX "OvertimeEntry_from_punches_key" ON "OvertimeEntry" ("work_date", COALESCE('u' || "user_id", "number")) WHERE "from_punches";

-- 20261024000000_add_payment_requests, 20261106000000_payment_reference_optional
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_amount_check" CHECK ("amount" > 0);
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_paid_amount_check"
    CHECK ("paid_amount" IS NULL OR ("paid_amount" >= 0 AND "paid_amount" <= "amount" + "extra_amount"));
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_route_check"
    CHECK (("route" = 'CCM_ONLY') = "bill_details_required");
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_returned_check"
    CHECK ("status" <> 'INFO_REQUESTED' OR "returned_from" IN ('ADMIN_REVIEW', 'CCM_REVIEW'));
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_paid_check"
    CHECK ("status" NOT IN ('PAID', 'CLOSED')
           OR ("paid_at" IS NOT NULL AND "paid_amount" IS NOT NULL));
CREATE OR REPLACE FUNCTION fn_payment_event_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'PaymentRequestEvent rows cannot be changed';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_payment_event_immutable BEFORE UPDATE ON "PaymentRequestEvent"
    FOR EACH ROW EXECUTE FUNCTION fn_payment_event_immutable();

-- 20261025000000_add_payment_attachments
ALTER TABLE "PaymentAttachment" ADD CONSTRAINT "PaymentAttachment_size_check"
    CHECK ("size_bytes" > 0 AND "size_bytes" <= 5242880);
ALTER TABLE "PaymentAttachment" ADD CONSTRAINT "PaymentAttachment_mime_check"
    CHECK ("mime" IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'));
ALTER TABLE "PaymentAttachment" ADD CONSTRAINT "PaymentAttachment_no_duplicate"
    EXCLUDE USING btree ("request_id" WITH =, "sha256" WITH =) WHERE ("deleted_at" IS NULL);

-- 20261026000000_add_whatsapp_messages, 20261027000000_add_whatsapp_link
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_phone_check"
    CHECK ("to_phone" IS NULL OR "to_phone" ~ '^\+[1-9][0-9]{7,14}$');
-- (link rule as widened by 20270112000000_approval_permissions)
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_link_check"
    CHECK ("link" IS NULL OR "link" ~ '^[a-z]+(/[0-9]+){1,2}$' OR "link" ~ '^approvals(/[a-z_]+/[0-9]+)?$');

-- 20261028000000_add_app_settings
ALTER TABLE "AppSetting" ADD CONSTRAINT "AppSetting_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,63}$');

-- Whole-order adjustments: Extra / Less only, always a positive figure (20261109000000).
ALTER TABLE "OrderAdjustment" ADD CONSTRAINT "OrderAdjustment_type_check" CHECK ("type" IN ('ExtraAmount', 'LessAmount'));
ALTER TABLE "OrderAdjustment" ADD CONSTRAINT "OrderAdjustment_amount_check" CHECK ("amount" > 0);

-- 20261122030000_machines
-- The six machines.
INSERT INTO "Machine" ("name", "sort_order") VALUES
  ('CNC', 1), ('Epson', 2), ('Solvent', 3), ('UV Machine', 4), ('Outward', 5), ('Order Sheet', 6)
ON CONFLICT DO NOTHING;

-- A new line, or a line whose line item changes, takes the line item's default machine unless
-- one was given. Every path that writes lines (forms, bulk upload, approved requests) gets it.
-- 20261230000000: a line's machine is stamped with the time it was given, whichever path sets it.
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

DROP TRIGGER IF EXISTS order_item_default_machine ON "OrderItem";
CREATE TRIGGER order_item_default_machine
  BEFORE INSERT OR UPDATE OF media, machine_id ON "OrderItem"
  FOR EACH ROW EXECUTE FUNCTION order_item_default_machine();

-- 20261230000000_accounts_attendance_drafts
ALTER TABLE "OrderPayment" ADD CONSTRAINT "OrderPayment_amount_check" CHECK ("amount" <> 0);
ALTER TABLE "Media" ADD CONSTRAINT "Media_hsn_check" CHECK ("hsn_code" IS NULL OR "hsn_code" ~ '^([0-9]{6}|[0-9]{8})$');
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

-- 20270101000000_machine_parts_payees_reopen
CREATE OR REPLACE FUNCTION order_item_drop_stale_parts() RETURNS trigger AS $$
BEGIN
  IF NEW.machine_id IS DISTINCT FROM OLD.machine_id AND NOT EXISTS (
    SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = NEW.id AND p.machine_id = NEW.machine_id
  ) THEN
    DELETE FROM "OrderItemMachine" WHERE order_item_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER order_item_drop_stale_parts
  AFTER UPDATE ON "OrderItem"
  FOR EACH ROW EXECUTE FUNCTION order_item_drop_stale_parts();
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_payee_check"
    CHECK ("payee_id" IS NULL OR "payee_name" IS NULL);
-- Only a payee given by name may be without a number or a QR, and never once the money is sent.
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_upi_check"
    CHECK ("upi_id" IS NOT NULL OR "qr_id" IS NOT NULL OR ("payee_name" IS NOT NULL AND "status" NOT IN ('PAID', 'CLOSED')));

-- 20270105000000_media_machines
-- A new line, or a line whose line item changes, takes the line item's default machine unless one
-- was given. With several default machines it is the main one, or the first in use when the main
-- one is switched off. Correcting or merging a name (app.renaming_names) is not a change of line
-- item, so those lines keep the machines they have.
CREATE OR REPLACE FUNCTION order_item_default_machine() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.machine_id IS NULL)
     OR (TG_OP = 'UPDATE' AND NEW.media IS DISTINCT FROM OLD.media AND NEW.machine_id IS NOT DISTINCT FROM OLD.machine_id
         AND COALESCE(current_setting('app.renaming_names', true), '') <> 'on') THEN
    SELECT COALESCE(
             (SELECT mm.machine_id FROM "MediaMachine" mm JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active
               WHERE mm.media_id = m.id
               ORDER BY (mm.machine_id = m.default_machine_id) DESC NULLS LAST, mm.machine_id LIMIT 1),
             m.default_machine_id)
      INTO NEW.machine_id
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

-- A line whose line item has several default machines waits on each of them. Work that has begun,
-- or is finished, is left alone. The name sorts after order_item_drop_stale_parts on purpose:
-- triggers run in name order, so old parts are cleared first.
CREATE OR REPLACE FUNCTION order_item_media_parts() RETURNS trigger AS $$
DECLARE
  ids INTEGER[];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.media IS NOT DISTINCT FROM OLD.media
     OR COALESCE(current_setting('app.renaming_names', true), '') = 'on') THEN
    RETURN NULL;
  END IF;
  IF NEW.machine_id IS NULL OR NEW.production_completed OR NEW.started_at IS NOT NULL OR NEW.installed_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM "OrderItemAssignment" a WHERE a.order_item_id = NEW.id)
     OR EXISTS (SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = NEW.id AND (p.started_at IS NOT NULL OR p.completed_at IS NOT NULL)) THEN
    RETURN NULL;
  END IF;
  DELETE FROM "OrderItemMachine" WHERE order_item_id = NEW.id;
  -- A line sent back waits for the Production Executive to pick its machines.
  IF NEW.returned_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(mm.machine_id) INTO ids
    FROM "Media" m
    JOIN "MediaMachine" mm ON mm.media_id = m.id
    JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active
   WHERE lower(m.name) = lower(NEW.media);
  IF cardinality(ids) > 1 AND NEW.machine_id = ANY (ids) THEN
    INSERT INTO "OrderItemMachine" ("order_item_id", "machine_id", "assigned_at")
    SELECT NEW.id, x, now() AT TIME ZONE 'UTC' FROM unnest(ids) AS x;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER order_item_media_parts
  AFTER INSERT OR UPDATE OF media ON "OrderItem"
  FOR EACH ROW EXECUTE FUNCTION order_item_media_parts();

-- 20270106000000_day_sheets_bill_tax
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_tax_check" CHECK ("tax_amount" >= 0);

-- 20270128000000_redo_transport_claims_nav
-- One transportation line per order, and one line item that stands for it.
CREATE UNIQUE INDEX "OrderItem_one_transport_key" ON "OrderItem" ("order_id") WHERE "is_transport";
CREATE UNIQUE INDEX "Media_one_transport_key" ON "Media" ("is_transport") WHERE "is_transport";
ALTER TABLE "ClientPaymentClaim" ADD CONSTRAINT "ClientPaymentClaim_amount_check" CHECK ("amount" > 0);

-- 20270130000000_branches
INSERT INTO "Branch" ("id", "name", "code", "address", "phone", "is_active", "is_default") VALUES
  (1, 'Hyderabad', 'HYD', '# 2-3-790/4/A, Zinda Tilsmat Road, Shanthinagar, Golnaka, Amberpet, Hyderabad, Telangana - 500013', '+91 8143222100', true, true),
  (2, 'Vijayawada', 'VJA', '# 17-6-140/1, Near Ratnadeep Supermarket, Umashankar Nagar, Kanuru, Vijayawada, Andhra Pradesh - 520007', '+91 9779770999', false, false),
  (3, 'Bangalore', 'BLR', '195/175/3, Opp. Village Panchayath Office, Bannerghatta Road, Bilekahalli, Bengaluru - 500076', '+91 8143222900', false, false);
SELECT setval(pg_get_serial_sequence('"Branch"', 'id'), 3);
-- Exactly one branch takes what nothing else places.
CREATE UNIQUE INDEX "Branch_one_default_key" ON "Branch" ("is_default") WHERE "is_default";

-- People: branch roles always have a branch, head office roles never do. The Operations Head may
-- have one, which will make them a Branch Head. Mirrors utils/branches.ts.
CREATE OR REPLACE FUNCTION user_branch() RETURNS trigger AS $$
BEGIN
  IF NEW.role::text IN ('CSM', 'OPERATION_MANAGER', 'PRODUCTION_MANAGER', 'PRODUCTION', 'DESIGNER', 'PASTER', 'HELPER', 'DRIVER') THEN
    NEW.branch_id := COALESCE(NEW.branch_id, (SELECT id FROM "Branch" WHERE is_default));
  ELSIF NEW.role::text <> 'OPERATIONS_HEAD' THEN
    NEW.branch_id := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_branch BEFORE INSERT OR UPDATE OF role, branch_id ON "User"
  FOR EACH ROW EXECUTE FUNCTION user_branch();

-- Records: a branch given is kept; otherwise it follows the order or the person behind it. Many
-- places make these rows, so the rule is here and none can forget it.
CREATE OR REPLACE FUNCTION record_branch() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only WorkJob: a job linked to its order later moves to the order's branch.
    IF NEW.order_id IS NOT NULL AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
      NEW.branch_id := COALESCE((SELECT branch_id FROM "Order" WHERE id = NEW.order_id), NEW.branch_id);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.branch_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'Order' THEN
    -- General expense numbers belong to no branch.
    IF NEW.is_general THEN
      RETURN NEW;
    END IF;
    NEW.branch_id := (SELECT branch_id FROM "User" WHERE id = NEW.created_by);
  ELSIF TG_TABLE_NAME = 'WorkJob' THEN
    NEW.branch_id := COALESCE(
      (SELECT branch_id FROM "Order" WHERE id = NEW.order_id),
      (SELECT branch_id FROM "User" WHERE id = NEW.csm_user_id),
      (SELECT branch_id FROM "User" WHERE id = NEW.created_by));
  ELSIF TG_TABLE_NAME = 'Recce' THEN
    NEW.branch_id := (SELECT branch_id FROM "User" WHERE id = NEW.created_by);
  END IF;
  NEW.branch_id := COALESCE(NEW.branch_id, (SELECT id FROM "Branch" WHERE is_default));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER order_branch BEFORE INSERT ON "Order" FOR EACH ROW EXECUTE FUNCTION record_branch();
CREATE TRIGGER work_job_branch BEFORE INSERT OR UPDATE OF order_id ON "WorkJob" FOR EACH ROW EXECUTE FUNCTION record_branch();
CREATE TRIGGER recce_branch BEFORE INSERT ON "Recce" FOR EACH ROW EXECUTE FUNCTION record_branch();
CREATE TRIGGER machine_branch BEFORE INSERT ON "Machine" FOR EACH ROW EXECUTE FUNCTION record_branch();
CREATE TRIGGER vehicle_branch BEFORE INSERT ON "Vehicle" FOR EACH ROW EXECUTE FUNCTION record_branch();
-- The starter machines above came before the branches: the migration makes what exists Hyderabad's.
UPDATE "Machine" SET branch_id = 1 WHERE branch_id IS NULL;

CREATE TRIGGER trg_branch_audit AFTER UPDATE OR DELETE ON "Branch" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- Moving a person to another branch is logged like a change of role.
DROP TRIGGER IF EXISTS trg_user_audit_update ON "User";
CREATE TRIGGER trg_user_audit_update AFTER UPDATE ON "User" FOR EACH ROW
  WHEN (
    OLD.role IS DISTINCT FROM NEW.role
    OR OLD.is_active IS DISTINCT FROM NEW.is_active
    OR OLD.is_super_admin IS DISTINCT FROM NEW.is_super_admin
    OR OLD.username IS DISTINCT FROM NEW.username
    OR OLD.password IS DISTINCT FROM NEW.password
    OR OLD.branch_id IS DISTINCT FROM NEW.branch_id
  )
  EXECUTE FUNCTION fn_audit_user_row();

-- 20270131000000_branch_machines
-- A new line, or a line whose line item changes, takes the default machine that its order's branch
-- has for the line item, unless one was given. With several there it is the main one, or the first in
-- use when the main one is switched off. A branch with no machine for it leaves the line without one,
-- waiting for the Production Executive: work never goes to another branch (owner, 2026-12-29).
-- Correcting or merging a name (app.renaming_names) is not a change of line item.
CREATE OR REPLACE FUNCTION order_item_default_machine() RETURNS trigger AS $$
DECLARE
  of_branch INTEGER;
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.machine_id IS NULL)
     OR (TG_OP = 'UPDATE' AND NEW.media IS DISTINCT FROM OLD.media AND NEW.machine_id IS NOT DISTINCT FROM OLD.machine_id
         AND COALESCE(current_setting('app.renaming_names', true), '') <> 'on') THEN
    of_branch := COALESCE((SELECT branch_id FROM "Order" WHERE id = NEW.order_id), (SELECT id FROM "Branch" WHERE is_default));
    NEW.machine_id := (
      SELECT k.id
        FROM "Media" m
        JOIN "Machine" k ON k.branch_id = of_branch
         AND (k.id = m.default_machine_id
              OR EXISTS (SELECT 1 FROM "MediaMachine" mm WHERE mm.media_id = m.id AND mm.machine_id = k.id))
       WHERE lower(m.name) = lower(NEW.media)
       ORDER BY k.is_active DESC, (k.id = m.default_machine_id) DESC NULLS LAST, k.id
       LIMIT 1);
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE COALESCE(NEW.machine_assigned_at, now() AT TIME ZONE 'UTC') END;
  ELSIF NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE now() AT TIME ZONE 'UTC' END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The parts of a line whose item has several default machines: those of the order's branch only.
CREATE OR REPLACE FUNCTION order_item_media_parts() RETURNS trigger AS $$
DECLARE
  ids INTEGER[];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.media IS NOT DISTINCT FROM OLD.media
     OR COALESCE(current_setting('app.renaming_names', true), '') = 'on') THEN
    RETURN NULL;
  END IF;
  IF NEW.machine_id IS NULL OR NEW.production_completed OR NEW.started_at IS NOT NULL OR NEW.installed_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM "OrderItemAssignment" a WHERE a.order_item_id = NEW.id)
     OR EXISTS (SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = NEW.id AND (p.started_at IS NOT NULL OR p.completed_at IS NOT NULL)) THEN
    RETURN NULL;
  END IF;
  DELETE FROM "OrderItemMachine" WHERE order_item_id = NEW.id;
  -- A line sent back waits for the Production Executive to pick its machines.
  IF NEW.returned_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(mm.machine_id) INTO ids
    FROM "Media" m
    JOIN "MediaMachine" mm ON mm.media_id = m.id
    JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active
   WHERE lower(m.name) = lower(NEW.media)
     AND k.branch_id = COALESCE((SELECT branch_id FROM "Order" WHERE id = NEW.order_id), (SELECT id FROM "Branch" WHERE is_default));
  IF cardinality(ids) > 1 AND NEW.machine_id = ANY (ids) THEN
    INSERT INTO "OrderItemMachine" ("order_item_id", "machine_id", "assigned_at")
    SELECT NEW.id, x, now() AT TIME ZONE 'UTC' FROM unnest(ids) AS x;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- 20270201000000_client_branch_csm
-- A person moved to another branch no longer looks after clients in the one they left: those clients
-- are open to that branch's CSMs until the admin gives them to one (docs/planning/BRANCHES_PLAN.md).
CREATE OR REPLACE FUNCTION user_leaves_clients() RETURNS trigger AS $$
BEGIN
  UPDATE "ClientBranchCsm" SET csm_user_id = NULL WHERE csm_user_id = NEW.id AND branch_id <> NEW.branch_id;
  UPDATE "ClientBranchCsm" SET backup_csm_user_id = NULL, backup_finance = false, backup_conversion = false
   WHERE backup_csm_user_id = NEW.id AND branch_id <> NEW.branch_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_leaves_clients AFTER UPDATE OF branch_id ON "User" FOR EACH ROW
  WHEN (NEW.branch_id IS NOT NULL AND NEW.branch_id IS DISTINCT FROM OLD.branch_id)
  EXECUTE FUNCTION user_leaves_clients();
CREATE TRIGGER trg_client_branch_csm_audit AFTER UPDATE OR DELETE ON "ClientBranchCsm" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- 20270211000000_csm_targets_leave_credit_notes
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

-- 20270218000100_csm_orders_follow_branch
-- A CSM moved to another branch takes every order they made along, old and new (owner, 2026-12-31).
-- General expense numbers belong to no branch and stay. The order's field jobs go with it, but one still
-- open with a team of another branch stays with that team, who could not see it any more. A line nobody
-- has started takes the new branch's own machine, as a new line would; one with none there waits for
-- the Production Executive. Work begun or finished keeps the machine it was made on.
CREATE OR REPLACE FUNCTION move_csm_orders(person INTEGER, to_branch INTEGER) RETURNS void AS $$
DECLARE
  moved INTEGER[];
  waiting INTEGER[];
BEGIN
  WITH m AS (
    UPDATE "Order" SET branch_id = to_branch
     WHERE created_by = person AND NOT is_general AND branch_id IS DISTINCT FROM to_branch
    RETURNING id)
  SELECT array_agg(id) INTO moved FROM m;

  UPDATE "Recce" SET branch_id = to_branch WHERE created_by = person AND branch_id IS DISTINCT FROM to_branch;

  UPDATE "WorkJob" j SET branch_id = to_branch
   WHERE j.branch_id IS DISTINCT FROM to_branch
     AND (j.order_id = ANY (moved) OR (j.order_id IS NULL AND j.csm_user_id = person))
     AND NOT (j.status::text IN ('ASSIGNED', 'STARTED', 'HOLD')
              AND EXISTS (SELECT 1 FROM "WorkJobMember" w JOIN "User" u ON u.id = w.user_id
                           WHERE w.job_id = j.id AND u.branch_id IS DISTINCT FROM to_branch));

  SELECT array_agg(i.id) INTO waiting
    FROM "OrderItem" i
    JOIN "Order" o ON o.id = i.order_id
   WHERE i.order_id = ANY (moved)
     AND o.status::text NOT IN ('PaymentReceived', 'Completed')
     AND NOT i.production_completed AND i.started_at IS NULL AND i.installed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM "OrderItemAssignment" a WHERE a.order_item_id = i.id)
     AND NOT EXISTS (SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = i.id AND (p.started_at IS NOT NULL OR p.completed_at IS NOT NULL));

  DELETE FROM "OrderItemMachine" WHERE order_item_id = ANY (waiting);
  UPDATE "OrderItem" i SET machine_id = (
      SELECT k.id
        FROM "Media" m
        JOIN "Machine" k ON k.branch_id = to_branch AND NOT k.no_production
         AND (k.id = m.default_machine_id
              OR EXISTS (SELECT 1 FROM "MediaMachine" mm WHERE mm.media_id = m.id AND mm.machine_id = k.id))
       WHERE lower(m.name) = lower(i.media)
       ORDER BY k.is_active DESC, (k.id = m.default_machine_id) DESC NULLS LAST, k.id
       LIMIT 1)
   WHERE i.id = ANY (waiting);
  -- A line item with several machines there is shared between them. A line sent back waits instead.
  INSERT INTO "OrderItemMachine" ("order_item_id", "machine_id", "assigned_at")
  SELECT i.id, k.id, now() AT TIME ZONE 'UTC'
    FROM "OrderItem" i
    JOIN "Media" m ON lower(m.name) = lower(i.media)
    JOIN "MediaMachine" mm ON mm.media_id = m.id
    JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active AND NOT k.no_production AND k.branch_id = to_branch
   WHERE i.id = ANY (waiting) AND i.returned_at IS NULL AND i.machine_id IS NOT NULL
     AND (SELECT count(*) FROM "MediaMachine" x JOIN "Machine" y ON y.id = x.machine_id
           WHERE x.media_id = m.id AND y.is_active AND NOT y.no_production AND y.branch_id = to_branch) > 1;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION user_moves_orders() RETURNS trigger AS $$
BEGIN
  PERFORM move_csm_orders(NEW.id, NEW.branch_id);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_moves_orders AFTER UPDATE OF role, extra_roles, branch_id ON "User" FOR EACH ROW
  WHEN (NEW.branch_id IS NOT NULL AND NEW.branch_id IS DISTINCT FROM OLD.branch_id
        AND (NEW.role::text = 'CSM' OR 'CSM' = ANY (NEW.extra_roles::text[])))
  EXECUTE FUNCTION user_moves_orders();

-- 20270219000000_bio_machines
CREATE TRIGGER trg_bio_person_audit AFTER UPDATE OR DELETE ON "BioPerson" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- 20270221000000_attendance_requests
ALTER TABLE "AttendanceRequest" ADD CONSTRAINT "AttendanceRequest_person_check" CHECK (("user_id" IS NULL) <> ("number" IS NULL) AND "to_day" >= "day");
CREATE TRIGGER trg_attendance_request_audit AFTER UPDATE OR DELETE ON "AttendanceRequest" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- 20270223000000_payroll
CREATE TRIGGER trg_salary_rate_audit AFTER UPDATE OR DELETE ON "SalaryRate" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_salary_advance_audit AFTER UPDATE OR DELETE ON "SalaryAdvance" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_loan_entry_audit AFTER UPDATE OR DELETE ON "LoanEntry" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_pay_adjustment_audit AFTER UPDATE OR DELETE ON "PayAdjustment" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_payslip_audit AFTER UPDATE OR DELETE ON "Payslip" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();

-- From migration 20270225000100_jan2_changes.
-- Money and stock move in amounts above zero, except a stock count that corrects.
ALTER TABLE "PettyMove" ADD CONSTRAINT "petty_move_amount" CHECK (amount > 0 OR is_opening);
ALTER TABLE "PettyMove" ADD CONSTRAINT "petty_move_entry" CHECK ((kind = 'RECEIVED') = (entry_id IS NULL));
ALTER TABLE "StockMove" ADD CONSTRAINT "stock_move_total" CHECK (kind = 'ADJUST' OR total > 0);
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "purchase_amount" CHECK (amount > 0);
ALTER TABLE "PersonTiming" ADD CONSTRAINT "person_timing_shift" CHECK ((shift_in IS NULL) = (shift_out IS NULL));
CREATE TRIGGER trg_person_timing_audit AFTER UPDATE OR DELETE ON "PersonTiming" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_credit_note_line_audit AFTER UPDATE OR DELETE ON "CreditNoteLine" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_petty_entry_audit AFTER UPDATE OR DELETE ON "PettyEntry" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_petty_move_audit AFTER UPDATE OR DELETE ON "PettyMove" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_petty_day_close_audit AFTER UPDATE OR DELETE ON "PettyDayClose" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_stock_item_audit AFTER UPDATE OR DELETE ON "StockItem" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_stock_move_audit AFTER UPDATE OR DELETE ON "StockMove" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_purchase_bill_audit AFTER UPDATE OR DELETE ON "PurchaseBill" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_purchase_line_audit AFTER UPDATE OR DELETE ON "PurchaseLine" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_supplier_audit AFTER UPDATE OR DELETE ON "Supplier" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE OR REPLACE FUNCTION user_branch() RETURNS trigger AS $$
BEGIN
  IF NEW.role::text IN ('CSM', 'OPERATION_MANAGER', 'PRODUCTION_MANAGER', 'PRODUCTION', 'DESIGNER', 'PASTER', 'HELPER', 'DRIVER', 'BRANCH_MANAGER') THEN
    NEW.branch_id := COALESCE(NEW.branch_id, (SELECT id FROM "Branch" WHERE is_default));
  ELSIF NEW.role::text NOT IN ('PETTY_CASH_EXECUTIVE', 'INVENTORY_EXECUTIVE') THEN
    NEW.branch_id := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
UPDATE "Machine" SET is_outward = true WHERE lower(trim(name)) = 'outward';
