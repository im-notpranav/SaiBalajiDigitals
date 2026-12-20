-- Lines are installed one by one (owner, 2026-12-20): a store is installed when all its lines are.
ALTER TABLE "OrderItem" ADD COLUMN "installed_at" TIMESTAMP(3);
ALTER TABLE "OrderItem" ADD COLUMN "installed_by" INTEGER;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_installed_by_fkey" FOREIGN KEY ("installed_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Lines of stores already installed count as installed, at the store's time.
UPDATE "OrderItem" i SET "installed_at" = s."installed_at", "installed_by" = s."installed_by"
FROM "OrderStore" s WHERE i."order_store_id" = s."id" AND s."installed_at" IS NOT NULL;

-- The CSM sent an installation back (until the bill is raised), with a reason.
ALTER TABLE "OrderStore" ADD COLUMN "install_rejected_at" TIMESTAMP(3);
ALTER TABLE "OrderStore" ADD COLUMN "install_reject_reason" TEXT;
