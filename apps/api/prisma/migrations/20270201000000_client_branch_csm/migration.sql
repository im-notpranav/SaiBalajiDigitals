-- Branches, phase 4 (docs/planning/BRANCHES_PLAN.md): a client has its own CSM in each branch, and a
-- place is Base City for one branch. What exists today is Hyderabad's, the default branch.

CREATE TABLE "ClientBranchCsm" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "branch_id" INTEGER NOT NULL,
    "csm_user_id" INTEGER,
    "backup_csm_user_id" INTEGER,
    "backup_finance" BOOLEAN NOT NULL DEFAULT false,
    "backup_conversion" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ClientBranchCsm_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ClientBranchCsm_client_id_branch_id_key" ON "ClientBranchCsm"("client_id", "branch_id");
CREATE INDEX "ClientBranchCsm_csm_user_id_idx" ON "ClientBranchCsm"("csm_user_id");
CREATE INDEX "ClientBranchCsm_backup_csm_user_id_idx" ON "ClientBranchCsm"("backup_csm_user_id");
ALTER TABLE "ClientBranchCsm" ADD CONSTRAINT "ClientBranchCsm_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientBranchCsm" ADD CONSTRAINT "ClientBranchCsm_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientBranchCsm" ADD CONSTRAINT "ClientBranchCsm_csm_user_id_fkey" FOREIGN KEY ("csm_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ClientBranchCsm" ADD CONSTRAINT "ClientBranchCsm_backup_csm_user_id_fkey" FOREIGN KEY ("backup_csm_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "ClientBranchCsm" ("client_id", "branch_id", "csm_user_id", "backup_csm_user_id", "backup_finance", "backup_conversion")
SELECT c.id, b.id, c.csm_user_id, c.backup_csm_user_id, c.backup_finance, c.backup_conversion
  FROM "Client" c CROSS JOIN "Branch" b
 WHERE b.is_default AND (c.csm_user_id IS NOT NULL OR c.backup_csm_user_id IS NOT NULL);

ALTER TABLE "Client" DROP CONSTRAINT "Client_csm_user_id_fkey";
ALTER TABLE "Client" DROP CONSTRAINT "Client_backup_csm_user_id_fkey";
DROP INDEX "Client_csm_user_id_idx";
DROP INDEX "Client_backup_csm_user_id_idx";
ALTER TABLE "Client" DROP COLUMN "csm_user_id", DROP COLUMN "backup_csm_user_id", DROP COLUMN "backup_finance", DROP COLUMN "backup_conversion";

ALTER TABLE "Area" ADD COLUMN "base_branch_id" INTEGER;
ALTER TABLE "Area" ADD CONSTRAINT "Area_base_branch_id_fkey" FOREIGN KEY ("base_branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
UPDATE "Area" SET "base_branch_id" = (SELECT id FROM "Branch" WHERE is_default) WHERE "locality" = 'LOCAL';
ALTER TABLE "Area" DROP COLUMN "locality";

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
