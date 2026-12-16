-- 2026-12-16: a client's own login (sees only that client's orders) and quotation revisions.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'CLIENT';

ALTER TABLE "User" ADD COLUMN "client_id" INTEGER;
ALTER TABLE "User" ADD CONSTRAINT "User_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "User_client_id_idx" ON "User"("client_id");

ALTER TABLE "Quotation" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;
