-- The client portal, steps 2 to 4 (owner, 2026-12-30): statements of unpaid bills, news and ratings
-- on an order, alerts on its progress, and before and after photos of each store.

-- CreateEnum
CREATE TYPE "JobPhotoKind" AS ENUM ('BEFORE', 'AFTER');

-- CreateEnum
CREATE TYPE "JobPhotoState" AS ENUM ('WAITING', 'SHOWN', 'RETAKE');

-- AlterTable
ALTER TABLE "Recce" ADD COLUMN     "client_shown_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ClientStatement" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "bills" INTEGER NOT NULL,
    "due" DECIMAL(14,2) NOT NULL,
    "overdue" DECIMAL(14,2) NOT NULL,
    "email_to" TEXT,
    "email_tries" INTEGER NOT NULL DEFAULT 0,
    "email_error" TEXT,
    "emailed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderUpdate" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "author_id" INTEGER,
    "author_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderFeedback" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "given_by" INTEGER,
    "given_name" TEXT NOT NULL,
    "reply" TEXT,
    "replied_by" INTEGER,
    "reply_name" TEXT,
    "replied_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientStageAlert" (
    "order_id" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientStageAlert_pkey" PRIMARY KEY ("order_id","key")
);

-- CreateTable
CREATE TABLE "JobPhoto" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "order_store_id" INTEGER NOT NULL,
    "job_id" INTEGER,
    "kind" "JobPhotoKind" NOT NULL,
    "state" "JobPhotoState" NOT NULL DEFAULT 'WAITING',
    "retake_reason" TEXT,
    "checked_by" INTEGER,
    "checked_at" TIMESTAMP(3),
    "taken_by" INTEGER,
    "taken_name" TEXT NOT NULL,
    "storage" TEXT NOT NULL,
    "storage_key" TEXT,
    "data" BYTEA,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientStatement_client_id_kind_period_key" ON "ClientStatement"("client_id", "kind", "period");

-- CreateIndex
CREATE INDEX "OrderUpdate_order_id_created_at_idx" ON "OrderUpdate"("order_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "OrderFeedback_order_id_key" ON "OrderFeedback"("order_id");

-- CreateIndex
CREATE INDEX "JobPhoto_order_id_idx" ON "JobPhoto"("order_id");

-- CreateIndex
CREATE INDEX "JobPhoto_order_store_id_idx" ON "JobPhoto"("order_store_id");

-- CreateIndex
CREATE INDEX "JobPhoto_job_id_idx" ON "JobPhoto"("job_id");

-- CreateIndex
CREATE INDEX "JobPhoto_state_idx" ON "JobPhoto"("state");

-- AddForeignKey
ALTER TABLE "ClientStatement" ADD CONSTRAINT "ClientStatement_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderUpdate" ADD CONSTRAINT "OrderUpdate_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderFeedback" ADD CONSTRAINT "OrderFeedback_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientStageAlert" ADD CONSTRAINT "ClientStageAlert_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobPhoto" ADD CONSTRAINT "JobPhoto_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobPhoto" ADD CONSTRAINT "JobPhoto_order_store_id_fkey" FOREIGN KEY ("order_store_id") REFERENCES "OrderStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobPhoto" ADD CONSTRAINT "JobPhoto_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "WorkJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- What happened before this release is old news: the client is not alerted about it.
INSERT INTO "ClientStageAlert" ("order_id", "key")
SELECT DISTINCT "order_id", 'printing' FROM "OrderItem" WHERE "started_at" IS NOT NULL
UNION ALL
SELECT "order_id", 'store:' || "id" FROM "OrderStore" WHERE "installed_at" IS NOT NULL
UNION ALL
SELECT "order_id", 'job:' || "id" || ':' || to_char("start_date", 'YYYY-MM-DD') FROM "WorkJob" WHERE "started_at" IS NOT NULL AND "order_id" IS NOT NULL;
