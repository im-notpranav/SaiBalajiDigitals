-- Branches, phase 1 (owner, 2026-12-29): Hyderabad, Vijayawada and Bangalore. Everything so far is
-- Hyderabad's; head office staff have no branch. Nothing looks different yet. The addresses are
-- the ones already printed on quotations.
CREATE TABLE "Branch" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Branch_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Branch_name_key" ON "Branch"("name");
CREATE UNIQUE INDEX "Branch_code_key" ON "Branch"("code");

INSERT INTO "Branch" ("id", "name", "code", "address", "phone", "is_active", "is_default") VALUES
  (1, 'Hyderabad', 'HYD', '# 2-3-790/4/A, Zinda Tilsmat Road, Shanthinagar, Golnaka, Amberpet, Hyderabad, Telangana - 500013', '+91 8143222100', true, true),
  (2, 'Vijayawada', 'VJA', '# 17-6-140/1, Near Ratnadeep Supermarket, Umashankar Nagar, Kanuru, Vijayawada, Andhra Pradesh - 520007', '+91 9779770999', false, false),
  (3, 'Bangalore', 'BLR', '195/175/3, Opp. Village Panchayath Office, Bannerghatta Road, Bilekahalli, Bengaluru - 500076', '+91 8143222900', false, false);
SELECT setval(pg_get_serial_sequence('"Branch"', 'id'), 3);

-- Added with a default, then without one: existing rows become Hyderabad at once, with no update
-- of each row that would copy every order into the audit log.
ALTER TABLE "User" ADD COLUMN "branch_id" INTEGER DEFAULT 1;
ALTER TABLE "User" ALTER COLUMN "branch_id" DROP DEFAULT;
ALTER TABLE "Order" ADD COLUMN "branch_id" INTEGER DEFAULT 1;
ALTER TABLE "Order" ALTER COLUMN "branch_id" DROP DEFAULT;
ALTER TABLE "WorkJob" ADD COLUMN "branch_id" INTEGER DEFAULT 1;
ALTER TABLE "WorkJob" ALTER COLUMN "branch_id" DROP DEFAULT;
ALTER TABLE "Recce" ADD COLUMN "branch_id" INTEGER DEFAULT 1;
ALTER TABLE "Recce" ALTER COLUMN "branch_id" DROP DEFAULT;
ALTER TABLE "Machine" ADD COLUMN "branch_id" INTEGER DEFAULT 1;
ALTER TABLE "Machine" ALTER COLUMN "branch_id" DROP DEFAULT;
ALTER TABLE "Vehicle" ADD COLUMN "branch_id" INTEGER DEFAULT 1;
ALTER TABLE "Vehicle" ALTER COLUMN "branch_id" DROP DEFAULT;

SELECT set_config('app.skip_audit', 'on', true);
UPDATE "Order" SET "branch_id" = NULL WHERE "is_general";
SELECT set_config('app.skip_audit', '', true);
UPDATE "User" SET "branch_id" = NULL
WHERE "role"::text NOT IN ('CSM', 'OPERATION_MANAGER', 'PRODUCTION_MANAGER', 'PRODUCTION', 'DESIGNER', 'PASTER', 'HELPER', 'DRIVER');

ALTER TABLE "User" ADD CONSTRAINT "User_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkJob" ADD CONSTRAINT "WorkJob_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Machine" ADD CONSTRAINT "Machine_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Vehicle" ADD CONSTRAINT "Vehicle_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "User_branch_id_idx" ON "User"("branch_id");
CREATE INDEX "Order_branch_id_idx" ON "Order"("branch_id");
CREATE INDEX "WorkJob_branch_id_idx" ON "WorkJob"("branch_id");
CREATE INDEX "Recce_branch_id_idx" ON "Recce"("branch_id");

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
