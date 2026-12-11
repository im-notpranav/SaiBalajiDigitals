-- Client owned by one CSM (plus an optional backup), and the admin's release of the order hold.
ALTER TABLE "Client" ADD COLUMN "csm_user_id" INTEGER;
ALTER TABLE "Client" ADD COLUMN "backup_csm_user_id" INTEGER;
ALTER TABLE "Client" ADD COLUMN "hold_release_orders" INTEGER;
ALTER TABLE "Client" ADD COLUMN "hold_release_until" TIMESTAMP(3);
ALTER TABLE "Client" ADD COLUMN "hold_release_note" TEXT;
ALTER TABLE "Client" ADD COLUMN "hold_release_by" INTEGER;
ALTER TABLE "Client" ADD COLUMN "hold_release_at" TIMESTAMP(3);

CREATE INDEX "Client_csm_user_id_idx" ON "Client"("csm_user_id");
CREATE INDEX "Client_backup_csm_user_id_idx" ON "Client"("backup_csm_user_id");

ALTER TABLE "Client" ADD CONSTRAINT "Client_csm_user_id_fkey" FOREIGN KEY ("csm_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Client" ADD CONSTRAINT "Client_backup_csm_user_id_fkey" FOREIGN KEY ("backup_csm_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
