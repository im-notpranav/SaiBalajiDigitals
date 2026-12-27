-- Installations on a recce (owner, 2026-12-27): the CSM or the Admin asks for one and picks the
-- Pasters or Helpers, who send an after photo for each measurement; it fills the After box of the
-- PDF and PPT.

ALTER TYPE "RecceShotKind" ADD VALUE IF NOT EXISTS 'AFTER';

ALTER TABLE "RecceWork" ADD COLUMN "after_at" TIMESTAMP(3);
ALTER TABLE "RecceWork" ADD COLUMN "after_by" INTEGER;
ALTER TABLE "RecceWork" ADD COLUMN "redo_reason" TEXT;
ALTER TABLE "RecceWork" ADD CONSTRAINT "RecceWork_after_by_fkey" FOREIGN KEY ("after_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A work now has two photos: before (WORK) and after (AFTER).
DROP INDEX "RecceShot_work_id_key";
CREATE UNIQUE INDEX "RecceShot_work_id_kind_key" ON "RecceShot"("work_id", "kind");

CREATE TABLE "RecceInstall" (
    "id" SERIAL NOT NULL,
    "recce_id" INTEGER NOT NULL,
    "requested_by" INTEGER NOT NULL,
    "due_date" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3),
    CONSTRAINT "RecceInstall_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RecceInstall_recce_id_key" ON "RecceInstall"("recce_id");
CREATE INDEX "RecceInstall_requested_by_idx" ON "RecceInstall"("requested_by");
CREATE INDEX "RecceInstall_finished_at_idx" ON "RecceInstall"("finished_at");
ALTER TABLE "RecceInstall" ADD CONSTRAINT "RecceInstall_recce_id_fkey" FOREIGN KEY ("recce_id") REFERENCES "Recce"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecceInstall" ADD CONSTRAINT "RecceInstall_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "RecceInstallMember" (
    "install_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    CONSTRAINT "RecceInstallMember_pkey" PRIMARY KEY ("install_id", "user_id")
);
CREATE INDEX "RecceInstallMember_user_id_idx" ON "RecceInstallMember"("user_id");
ALTER TABLE "RecceInstallMember" ADD CONSTRAINT "RecceInstallMember_install_id_fkey" FOREIGN KEY ("install_id") REFERENCES "RecceInstall"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecceInstallMember" ADD CONSTRAINT "RecceInstallMember_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
