-- Leads and the Telecaller role (owner, 2026-12-27). A lead goes to a CSM, who follows it up and
-- makes the order. A quotation on a lead has no client until that order is made.

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'ASSIGNED', 'FOLLOW_UP', 'RECCE', 'QUOTED', 'CONVERTED', 'LOST');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'TELECALLER';

-- AlterTable
ALTER TABLE "Recce" ADD COLUMN     "lead_id" INTEGER;

-- AlterTable
ALTER TABLE "Quotation" ADD COLUMN     "lead_id" INTEGER,
ALTER COLUMN "client_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "LeadSequence" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LeadSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" SERIAL NOT NULL,
    "lead_no" TEXT NOT NULL,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "company_name" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "area_name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "requirements" TEXT NOT NULL,
    "remarks" TEXT,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "csm_user_id" INTEGER,
    "assigned_by" INTEGER,
    "round" INTEGER NOT NULL DEFAULT 1,
    "round_started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "first_assigned_at" TIMESTAMP(3),
    "assigned_at" TIMESTAMP(3),
    "first_follow_up_at" TIMESTAMP(3),
    "proposal_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "next_follow_up" DATE,
    "reminded_for" DATE,
    "late_alerted" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lost_reason" TEXT,
    "lost_remark" TEXT,
    "order_id" INTEGER,
    "order_no" TEXT,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadFollowUp" (
    "id" SERIAL NOT NULL,
    "lead_id" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "round" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "next_date" DATE NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadFollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadMessage" (
    "id" SERIAL NOT NULL,
    "lead_id" INTEGER NOT NULL,
    "author_id" INTEGER,
    "author_name" TEXT NOT NULL,
    "author_role" "Role" NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadEvent" (
    "id" SERIAL NOT NULL,
    "lead_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "actor_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Lead_lead_no_key" ON "Lead"("lead_no");

-- CreateIndex
CREATE INDEX "Lead_status_idx" ON "Lead"("status");

-- CreateIndex
CREATE INDEX "Lead_created_by_idx" ON "Lead"("created_by");

-- CreateIndex
CREATE INDEX "Lead_csm_user_id_idx" ON "Lead"("csm_user_id");

-- CreateIndex
CREATE INDEX "Lead_mobile_idx" ON "Lead"("mobile");

-- CreateIndex
CREATE INDEX "Lead_created_at_idx" ON "Lead"("created_at");

-- CreateIndex
CREATE INDEX "Lead_order_id_idx" ON "Lead"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "LeadFollowUp_lead_id_seq_key" ON "LeadFollowUp"("lead_id", "seq");

-- CreateIndex
CREATE INDEX "LeadMessage_lead_id_created_at_idx" ON "LeadMessage"("lead_id", "created_at");

-- CreateIndex
CREATE INDEX "LeadEvent_lead_id_created_at_idx" ON "LeadEvent"("lead_id", "created_at");

-- CreateIndex
CREATE INDEX "Recce_lead_id_idx" ON "Recce"("lead_id");

-- CreateIndex
CREATE INDEX "Quotation_lead_id_idx" ON "Quotation"("lead_id");

-- AddForeignKey
ALTER TABLE "Recce" ADD CONSTRAINT "Recce_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_csm_user_id_fkey" FOREIGN KEY ("csm_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadFollowUp" ADD CONSTRAINT "LeadFollowUp_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadFollowUp" ADD CONSTRAINT "LeadFollowUp_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadMessage" ADD CONSTRAINT "LeadMessage_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadMessage" ADD CONSTRAINT "LeadMessage_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEvent" ADD CONSTRAINT "LeadEvent_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEvent" ADD CONSTRAINT "LeadEvent_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

