-- Recce module (owner, 2026-12-12): store surveys by pasters. The PDF/PPT is made on tap after
-- submit; every photo and file is deleted at midnight (India time), only the details stay.
-- CreateEnum
CREATE TYPE "RecceStatus" AS ENUM ('DRAFT', 'SUBMITTED');

-- CreateEnum
CREATE TYPE "RecceShotKind" AS ENUM ('OUTSIDE', 'INSIDE1', 'INSIDE2', 'WORK');

-- CreateTable
CREATE TABLE "RecceSequence" (
    "year_code" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "RecceSequence_pkey" PRIMARY KEY ("year_code")
);

-- CreateTable
CREATE TABLE "Recce" (
    "id" SERIAL NOT NULL,
    "recce_no" TEXT,
    "status" "RecceStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" INTEGER NOT NULL,
    "client_id" INTEGER,
    "client_name" TEXT NOT NULL DEFAULT '',
    "store_name" TEXT NOT NULL DEFAULT '',
    "area_name" TEXT NOT NULL DEFAULT '',
    "address" TEXT,
    "manager_name" TEXT,
    "manager_phone" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "accuracy_m" DOUBLE PRECISION,
    "located_at" TIMESTAMP(3),
    "notes" TEXT,
    "order_id" INTEGER,
    "linked_by" INTEGER,
    "linked_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "purged_at" TIMESTAMP(3),
    "emailed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Recce_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecceWork" (
    "id" SERIAL NOT NULL,
    "recce_id" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "media_id" INTEGER,
    "media_name" TEXT NOT NULL,
    "placement" TEXT NOT NULL DEFAULT '',
    "width_in" DECIMAL(10,2) NOT NULL,
    "height_in" DECIMAL(10,2) NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecceWork_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecceShot" (
    "id" SERIAL NOT NULL,
    "recce_id" INTEGER NOT NULL,
    "kind" "RecceShotKind" NOT NULL,
    "work_id" INTEGER,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecceShot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecceShotBlob" (
    "shot_id" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "RecceShotBlob_pkey" PRIMARY KEY ("shot_id")
);

-- CreateTable
CREATE TABLE "RecceFile" (
    "id" SERIAL NOT NULL,
    "recce_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecceFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecceFileBlob" (
    "file_id" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "RecceFileBlob_pkey" PRIMARY KEY ("file_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Recce_recce_no_key" ON "Recce"("recce_no");

-- CreateIndex
CREATE INDEX "Recce_created_by_idx" ON "Recce"("created_by");

-- CreateIndex
CREATE INDEX "Recce_status_idx" ON "Recce"("status");

-- CreateIndex
CREATE INDEX "Recce_client_id_idx" ON "Recce"("client_id");

-- CreateIndex
CREATE INDEX "Recce_order_id_idx" ON "Recce"("order_id");

-- CreateIndex
CREATE INDEX "Recce_submitted_at_idx" ON "Recce"("submitted_at");

-- CreateIndex
CREATE INDEX "RecceWork_recce_id_idx" ON "RecceWork"("recce_id");

-- CreateIndex
CREATE UNIQUE INDEX "RecceShot_work_id_key" ON "RecceShot"("work_id");

-- CreateIndex
CREATE INDEX "RecceShot_recce_id_idx" ON "RecceShot"("recce_id");

-- CreateIndex
CREATE UNIQUE INDEX "RecceFile_recce_id_kind_key" ON "RecceFile"("recce_id", "kind");

-- AddForeignKey
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_linked_by_fkey" FOREIGN KEY ("linked_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceWork" ADD CONSTRAINT "RecceWork_recce_id_fkey" FOREIGN KEY ("recce_id") REFERENCES "Recce"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceWork" ADD CONSTRAINT "RecceWork_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "Media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceShot" ADD CONSTRAINT "RecceShot_recce_id_fkey" FOREIGN KEY ("recce_id") REFERENCES "Recce"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceShot" ADD CONSTRAINT "RecceShot_work_id_fkey" FOREIGN KEY ("work_id") REFERENCES "RecceWork"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceShotBlob" ADD CONSTRAINT "RecceShotBlob_shot_id_fkey" FOREIGN KEY ("shot_id") REFERENCES "RecceShot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceFile" ADD CONSTRAINT "RecceFile_recce_id_fkey" FOREIGN KEY ("recce_id") REFERENCES "Recce"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecceFileBlob" ADD CONSTRAINT "RecceFileBlob_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "RecceFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

