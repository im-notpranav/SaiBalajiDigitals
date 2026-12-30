-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "EmailMessage" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "to_email" TEXT NOT NULL,
    "cc" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reply_to" TEXT,
    "from_name" TEXT,
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "ref_type" TEXT,
    "ref_id" INTEGER,
    "sent_by" INTEGER,
    "status" "EmailStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailFile" (
    "id" SERIAL NOT NULL,
    "email_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "data" BYTEA,

    CONSTRAINT "EmailFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailMessage_status_next_attempt_at_idx" ON "EmailMessage"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "EmailMessage_created_at_idx" ON "EmailMessage"("created_at");

-- CreateIndex
CREATE INDEX "EmailMessage_ref_type_ref_id_idx" ON "EmailMessage"("ref_type", "ref_id");

-- CreateIndex
CREATE INDEX "EmailMessage_sent_by_idx" ON "EmailMessage"("sent_by");

-- CreateIndex
CREATE INDEX "EmailFile_email_id_idx" ON "EmailFile"("email_id");

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_sent_by_fkey" FOREIGN KEY ("sent_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailFile" ADD CONSTRAINT "EmailFile_email_id_fkey" FOREIGN KEY ("email_id") REFERENCES "EmailMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

