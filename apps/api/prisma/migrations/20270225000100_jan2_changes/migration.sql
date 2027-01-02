-- The owner's list of 2027-01-02: office timings, late permissions, petty cash, stock and purchases,
-- credit notes by line, CSM targets by orders, and more. See docs/planning/JAN2_CHANGES.md.

-- CreateEnum
CREATE TYPE "TargetBasis" AS ENUM ('SALARY', 'AMOUNT', 'ORDERS');

-- CreateEnum
CREATE TYPE "PettyMode" AS ENUM ('CASH', 'UPI', 'BANK');

-- CreateEnum
CREATE TYPE "PettyMoveKind" AS ENUM ('RECEIVED', 'GIVEN', 'RETURNED', 'EXTRA');

-- CreateEnum
CREATE TYPE "StockUnit" AS ENUM ('PIECE', 'METER', 'SFT');

-- CreateEnum
CREATE TYPE "StockMoveKind" AS ENUM ('IN', 'OUT', 'RETURN', 'ADJUST');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "whatsapp_group_link" TEXT,
ADD COLUMN     "whatsapp_group_name" TEXT;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "made_by" INTEGER,
ADD COLUMN     "made_by_name" TEXT,
ADD COLUMN     "promo_name" TEXT;

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "is_outward" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "FuelFill" ADD COLUMN     "bill_no" TEXT,
ADD COLUMN     "voucher_no" TEXT;

-- AlterTable
ALTER TABLE "Recce" ADD COLUMN     "close_reason" TEXT,
ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "closed_by" INTEGER;

-- AlterTable
ALTER TABLE "CsmTarget" ADD COLUMN     "basis" "TargetBasis" NOT NULL DEFAULT 'SALARY',
ADD COLUMN     "order_target" INTEGER;

-- AlterTable
ALTER TABLE "CsmIncentive" ADD COLUMN     "basis" "TargetBasis" NOT NULL DEFAULT 'SALARY',
ADD COLUMN     "order_target" INTEGER,
ADD COLUMN     "orders_done" INTEGER;

-- CreateTable
CREATE TABLE "CreditNoteLine" (
    "id" SERIAL NOT NULL,
    "credit_note_id" INTEGER NOT NULL,
    "order_item_id" INTEGER,
    "media" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "CreditNoteLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditNoteFile" (
    "id" SERIAL NOT NULL,
    "credit_note_id" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "uploaded_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditNoteFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonTiming" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "from_day" DATE NOT NULL,
    "shift_in" TEXT,
    "shift_out" TEXT,
    "set_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonTiming_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceShare" (
    "id" SERIAL NOT NULL,
    "day" DATE NOT NULL,
    "shared_by" INTEGER,
    "shared_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttendanceShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PettyEntry" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "branch_id" INTEGER,
    "day" DATE NOT NULL,
    "person_name" TEXT NOT NULL,
    "person_user_id" INTEGER,
    "extra_people" INTEGER NOT NULL DEFAULT 0,
    "order_id" INTEGER,
    "category" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "paid_by_id" INTEGER,
    "remarks" TEXT,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PettyEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PettyMove" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "branch_id" INTEGER,
    "kind" "PettyMoveKind" NOT NULL,
    "mode" "PettyMode" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "day" DATE NOT NULL,
    "entry_id" INTEGER,
    "from_name" TEXT,
    "from_user_id" INTEGER,
    "order_id" INTEGER,
    "reference" TEXT,
    "note" TEXT,
    "is_opening" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PettyMove_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PettyDayClose" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "cash_expected" DECIMAL(12,2) NOT NULL,
    "cash_counted" DECIMAL(12,2) NOT NULL,
    "bank_expected" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "closed_by" INTEGER,
    "closed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyDayClose_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PettyFile" (
    "id" SERIAL NOT NULL,
    "entry_id" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "uploaded_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockItem" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "unit" "StockUnit" NOT NULL DEFAULT 'PIECE',
    "cost_rate" DECIMAL(10,2),
    "low_at" DECIMAL(12,2),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMove" (
    "id" SERIAL NOT NULL,
    "item_id" INTEGER NOT NULL,
    "branch_id" INTEGER,
    "kind" "StockMoveKind" NOT NULL,
    "day" DATE NOT NULL,
    "qty" DECIMAL(12,2) NOT NULL,
    "size" DECIMAL(12,2) NOT NULL DEFAULT 1,
    "total" DECIMAL(14,2) NOT NULL,
    "cost_rate" DECIMAL(10,2),
    "order_id" INTEGER,
    "taken_by_id" INTEGER,
    "taken_by_name" TEXT,
    "purchase_line_id" INTEGER,
    "note" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMove_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "gstin" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseBill" (
    "id" SERIAL NOT NULL,
    "bill_date" DATE NOT NULL,
    "supplier_id" INTEGER NOT NULL,
    "bill_no" TEXT NOT NULL,
    "inward_no" TEXT,
    "order_id" INTEGER,
    "branch_id" INTEGER,
    "amount" DECIMAL(12,2) NOT NULL,
    "bought_by_id" INTEGER,
    "bought_by_name" TEXT,
    "paid_on" DATE,
    "paid_mode" TEXT,
    "paid_ref" TEXT,
    "paid_by_id" INTEGER,
    "paid_by_name" TEXT,
    "petty_entry_id" INTEGER,
    "payment_request_id" INTEGER,
    "gst2b_ok" BOOLEAN NOT NULL DEFAULT false,
    "remarks" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseBill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseLine" (
    "id" SERIAL NOT NULL,
    "purchase_id" INTEGER NOT NULL,
    "item_id" INTEGER NOT NULL,
    "qty" DECIMAL(12,2) NOT NULL,
    "size" DECIMAL(12,2) NOT NULL DEFAULT 1,
    "total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "PurchaseLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseFile" (
    "id" SERIAL NOT NULL,
    "purchase_id" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "uploaded_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CreditNoteLine_credit_note_id_idx" ON "CreditNoteLine"("credit_note_id");

-- CreateIndex
CREATE INDEX "CreditNoteLine_order_item_id_idx" ON "CreditNoteLine"("order_item_id");

-- CreateIndex
CREATE INDEX "CreditNoteFile_credit_note_id_idx" ON "CreditNoteFile"("credit_note_id");

-- CreateIndex
CREATE UNIQUE INDEX "PersonTiming_user_id_from_day_key" ON "PersonTiming"("user_id", "from_day");

-- CreateIndex
CREATE UNIQUE INDEX "AttendanceShare_day_key" ON "AttendanceShare"("day");

-- CreateIndex
CREATE INDEX "PettyEntry_user_id_day_idx" ON "PettyEntry"("user_id", "day");

-- CreateIndex
CREATE INDEX "PettyEntry_order_id_idx" ON "PettyEntry"("order_id");

-- CreateIndex
CREATE INDEX "PettyEntry_branch_id_idx" ON "PettyEntry"("branch_id");

-- CreateIndex
CREATE INDEX "PettyMove_user_id_day_idx" ON "PettyMove"("user_id", "day");

-- CreateIndex
CREATE INDEX "PettyMove_entry_id_idx" ON "PettyMove"("entry_id");

-- CreateIndex
CREATE INDEX "PettyMove_order_id_idx" ON "PettyMove"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "PettyDayClose_user_id_day_key" ON "PettyDayClose"("user_id", "day");

-- CreateIndex
CREATE INDEX "PettyFile_entry_id_idx" ON "PettyFile"("entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "StockItem_name_key" ON "StockItem"("name");

-- CreateIndex
CREATE INDEX "StockMove_item_id_idx" ON "StockMove"("item_id");

-- CreateIndex
CREATE INDEX "StockMove_order_id_idx" ON "StockMove"("order_id");

-- CreateIndex
CREATE INDEX "StockMove_day_idx" ON "StockMove"("day");

-- CreateIndex
CREATE INDEX "StockMove_purchase_line_id_idx" ON "StockMove"("purchase_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_name_key" ON "Supplier"("name");

-- CreateIndex
CREATE INDEX "PurchaseBill_bill_date_idx" ON "PurchaseBill"("bill_date");

-- CreateIndex
CREATE INDEX "PurchaseBill_supplier_id_bill_no_idx" ON "PurchaseBill"("supplier_id", "bill_no");

-- CreateIndex
CREATE INDEX "PurchaseBill_order_id_idx" ON "PurchaseBill"("order_id");

-- CreateIndex
CREATE INDEX "PurchaseBill_petty_entry_id_idx" ON "PurchaseBill"("petty_entry_id");

-- CreateIndex
CREATE INDEX "PurchaseBill_payment_request_id_idx" ON "PurchaseBill"("payment_request_id");

-- CreateIndex
CREATE INDEX "PurchaseLine_purchase_id_idx" ON "PurchaseLine"("purchase_id");

-- CreateIndex
CREATE INDEX "PurchaseFile_purchase_id_idx" ON "PurchaseFile"("purchase_id");

-- AddForeignKey
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNoteLine" ADD CONSTRAINT "CreditNoteLine_credit_note_id_fkey" FOREIGN KEY ("credit_note_id") REFERENCES "CreditNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNoteLine" ADD CONSTRAINT "CreditNoteLine_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNoteFile" ADD CONSTRAINT "CreditNoteFile_credit_note_id_fkey" FOREIGN KEY ("credit_note_id") REFERENCES "CreditNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditNoteFile" ADD CONSTRAINT "CreditNoteFile_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonTiming" ADD CONSTRAINT "PersonTiming_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonTiming" ADD CONSTRAINT "PersonTiming_set_by_fkey" FOREIGN KEY ("set_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceShare" ADD CONSTRAINT "AttendanceShare_shared_by_fkey" FOREIGN KEY ("shared_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyEntry" ADD CONSTRAINT "PettyEntry_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyEntry" ADD CONSTRAINT "PettyEntry_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyEntry" ADD CONSTRAINT "PettyEntry_person_user_id_fkey" FOREIGN KEY ("person_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyEntry" ADD CONSTRAINT "PettyEntry_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyEntry" ADD CONSTRAINT "PettyEntry_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyMove" ADD CONSTRAINT "PettyMove_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyMove" ADD CONSTRAINT "PettyMove_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyMove" ADD CONSTRAINT "PettyMove_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "PettyEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyMove" ADD CONSTRAINT "PettyMove_from_user_id_fkey" FOREIGN KEY ("from_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyMove" ADD CONSTRAINT "PettyMove_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyDayClose" ADD CONSTRAINT "PettyDayClose_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyDayClose" ADD CONSTRAINT "PettyDayClose_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyFile" ADD CONSTRAINT "PettyFile_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "PettyEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PettyFile" ADD CONSTRAINT "PettyFile_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_purchase_line_id_fkey" FOREIGN KEY ("purchase_line_id") REFERENCES "PurchaseLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMove" ADD CONSTRAINT "StockMove_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_bought_by_id_fkey" FOREIGN KEY ("bought_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_petty_entry_id_fkey" FOREIGN KEY ("petty_entry_id") REFERENCES "PettyEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "PaymentRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "PurchaseBill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseFile" ADD CONSTRAINT "PurchaseFile_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "PurchaseBill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseFile" ADD CONSTRAINT "PurchaseFile_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Money and stock move in amounts above zero, except a stock count that corrects.
ALTER TABLE "PettyMove" ADD CONSTRAINT "petty_move_amount" CHECK (amount > 0 OR is_opening);
ALTER TABLE "PettyMove" ADD CONSTRAINT "petty_move_entry" CHECK ((kind = 'RECEIVED') = (entry_id IS NULL));
ALTER TABLE "StockMove" ADD CONSTRAINT "stock_move_total" CHECK (kind = 'ADJUST' OR total > 0);
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "purchase_amount" CHECK (amount > 0);
ALTER TABLE "PersonTiming" ADD CONSTRAINT "person_timing_shift" CHECK ((shift_in IS NULL) = (shift_out IS NULL));

-- Who changed what, as for every other table with money or attendance.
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

-- People: a Branch Manager always has a branch; the Petty Cash and Inventory Executives may have
-- one; every other head office role has none. Mirrors utils/branches.ts.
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

-- A Branch Head (an Operations Head with a branch) is a Branch Manager from now on.
UPDATE "User" SET role = 'BRANCH_MANAGER' WHERE role::text = 'OPERATIONS_HEAD' AND branch_id IS NOT NULL;
-- So is branch staff who had it as a second role: as Operations Head they would now see every branch.
UPDATE "User" SET extra_roles = array_replace(extra_roles, 'OPERATIONS_HEAD'::"Role", 'BRANCH_MANAGER'::"Role")
WHERE branch_id IS NOT NULL AND 'OPERATIONS_HEAD'::"Role" = ANY (extra_roles);

-- Outward: material given out from stock.
UPDATE "Machine" SET is_outward = true WHERE lower(trim(name)) = 'outward';

-- The owner's Outward list with the cost of each item.
INSERT INTO "StockItem" ("name", "unit", "cost_rate") VALUES
  ('12M Pixel Led', 'PIECE', 30),
  ('12W COB Lights', 'PIECE', 650),
  ('150 Wats Adaptor', 'PIECE', 1550),
  ('15W Panel / Ceiling Lights', 'PIECE', 650),
  ('200W Power Supply', 'PIECE', 1450),
  ('200W Slim Power Supply', 'PIECE', 1250),
  ('24Wats COB Lights', 'PIECE', 850),
  ('300W Slim Power Supply', 'PIECE', 1250),
  ('3M Double Side Tape', 'PIECE', 850),
  ('3mm Sun Board', 'PIECE', 15),
  ('400W Slim Power Supply', 'PIECE', 1250),
  ('5mm Sun Board', 'PIECE', 30),
  ('5V Pixel Adaptor / Power Supply', 'PIECE', 2500),
  ('600W Power Supply', 'PIECE', 2500),
  ('9mm Led / Open Led / Button Led', 'PIECE', 6),
  ('ADS Module Led', 'PIECE', 12),
  ('Angular', 'PIECE', 180),
  ('Big Led', 'PIECE', 25),
  ('Black Spray', 'PIECE', 250),
  ('Bond', 'PIECE', 30),
  ('Clip on Frame Adapters', 'PIECE', 650),
  ('COB Lights / Ceiling Lights', 'PIECE', 650),
  ('Coloured Spray', 'PIECE', 250),
  ('Double Side Tape', 'PIECE', 250),
  ('Floor Mat Box', 'PIECE', 2),
  ('Focus Light', 'PIECE', 650),
  ('GSB Direct LED', 'PIECE', 35),
  ('Hatsun Led', 'PIECE', 1250),
  ('Hatsun Power Supply', 'PIECE', 1250),
  ('Havells Hoarding Light', 'PIECE', 1250),
  ('ILC Lights', 'PIECE', 2),
  ('Jaguar Lights Boxes', 'PIECE', 2),
  ('K-8000 Pixel Controller', 'PIECE', 4500),
  ('Led Modules Box', 'PIECE', 2000),
  ('Led Strip', 'PIECE', 350),
  ('Module Led', 'PIECE', 12),
  ('MS Pipe 25mm x 25mm', 'PIECE', 180),
  ('MS Pipe 50mm x 25mm', 'PIECE', 550),
  ('OPPO Adapter / Power Supply', 'PIECE', 1650),
  ('Power Supply 100W', 'PIECE', 1250),
  ('Power Supply 350W', 'PIECE', 1650),
  ('Power Supply 400W', 'PIECE', 1650),
  ('Rigid Bar LED', 'PIECE', 120),
  ('Roll Up Standee', 'PIECE', 1050),
  ('Silicon', 'PIECE', 250),
  ('Small Controller', 'PIECE', 2500),
  ('Special Adapter / Power Supply', 'PIECE', 1850),
  ('Studs', 'PIECE', 150),
  ('Surface Lights', 'PIECE', 650),
  ('Tube Lights', 'PIECE', 250),
  ('Warm White Led', 'PIECE', 12),
  ('Warm White Led Strip', 'PIECE', 350),
  ('Wipro Ceiling Lights', 'PIECE', 650),
  ('Wipro White Strips Light', 'PIECE', 650),
  ('Wire Bundle Box', 'PIECE', 1250)
ON CONFLICT ("name") DO NOTHING;

-- The same names in the Master Library belong to the Outward machine, as the list says, so that CSMs
-- no longer see them. A line item made on several machines is left alone. The machine each one had is
-- kept in the audit log, as the Master Library has no trigger of its own.
WITH o AS (SELECT id FROM "Machine" WHERE is_outward ORDER BY branch_id LIMIT 1),
was AS (
  SELECT m.id, m.name, m.default_machine_id, o.id AS outward_id
  FROM "Media" m CROSS JOIN o
  WHERE lower(m.name) IN (SELECT lower(name) FROM "StockItem")
    AND m.default_machine_id IS DISTINCT FROM o.id
    AND NOT EXISTS (SELECT 1 FROM "MediaMachine" mm WHERE mm.media_id = m.id)
),
kept AS (
  INSERT INTO "AuditLog" (table_name, record_id, action, user_name, old_data, new_data)
  SELECT 'Media', id, 'UPDATE', 'System', jsonb_build_object('name', name, 'default_machine_id', default_machine_id), jsonb_build_object('name', name, 'default_machine_id', outward_id)
  FROM was
)
UPDATE "Media" m SET default_machine_id = was.outward_id FROM was WHERE m.id = was.id;
