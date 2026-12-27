-- Client requests and complaints (owner, 2026-12-27). No audit triggers here on purpose: every Admin
-- reads the audit log, and a complaint is for the Super Admin alone.

CREATE TYPE "ClientTicketKind" AS ENUM ('REPAIR', 'NEW_SIGNAGE', 'BRANDING', 'COMPLAINT');

CREATE TYPE "ComplaintType" AS ENUM ('QUALITY', 'DELAY', 'STAFF', 'BILLING', 'OTHER');

CREATE TYPE "ClientTicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'DECLINED', 'CANCELLED');

ALTER TABLE "Order" ADD COLUMN     "request_id" INTEGER;

ALTER TABLE "Recce" ADD COLUMN     "request_id" INTEGER;

ALTER TABLE "Quotation" ADD COLUMN     "request_id" INTEGER;

CREATE TABLE "ClientTicketSequence" (
    "prefix" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ClientTicketSequence_pkey" PRIMARY KEY ("prefix")
);

CREATE TABLE "ClientTicket" (
    "id" SERIAL NOT NULL,
    "ticket_no" TEXT NOT NULL,
    "kind" "ClientTicketKind" NOT NULL,
    "complaint_type" "ComplaintType",
    "status" "ClientTicketStatus" NOT NULL DEFAULT 'OPEN',
    "client_id" INTEGER NOT NULL,
    "created_by" INTEGER NOT NULL,
    "about_order_id" INTEGER,
    "store_name" TEXT,
    "address" TEXT,
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "description" TEXT NOT NULL,
    "chargeable" BOOLEAN,
    "csm_user_id" INTEGER,
    "waiting_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMP(3),
    "late_alerted_at" TIMESTAMP(3),
    "decline_asked_at" TIMESTAMP(3),
    "decline_ask_reason" TEXT,
    "closed_at" TIMESTAMP(3),
    "close_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientTicket_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientTicketPhoto" (
    "id" SERIAL NOT NULL,
    "ticket_id" INTEGER NOT NULL,
    "storage" TEXT NOT NULL,
    "storage_key" TEXT,
    "data" BYTEA,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientTicketPhoto_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientTicketMessage" (
    "id" SERIAL NOT NULL,
    "ticket_id" INTEGER NOT NULL,
    "author_id" INTEGER,
    "author_name" TEXT NOT NULL,
    "from_client" BOOLEAN NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientTicketMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientTicketEvent" (
    "id" SERIAL NOT NULL,
    "ticket_id" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "for_client" BOOLEAN NOT NULL DEFAULT true,
    "actor_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientTicketEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClientTicket_ticket_no_key" ON "ClientTicket"("ticket_no");

CREATE INDEX "ClientTicket_client_id_idx" ON "ClientTicket"("client_id");

CREATE INDEX "ClientTicket_kind_status_idx" ON "ClientTicket"("kind", "status");

CREATE INDEX "ClientTicket_csm_user_id_idx" ON "ClientTicket"("csm_user_id");

CREATE INDEX "ClientTicket_about_order_id_idx" ON "ClientTicket"("about_order_id");

CREATE INDEX "ClientTicketPhoto_ticket_id_idx" ON "ClientTicketPhoto"("ticket_id");

CREATE INDEX "ClientTicketMessage_ticket_id_created_at_idx" ON "ClientTicketMessage"("ticket_id", "created_at");

CREATE INDEX "ClientTicketEvent_ticket_id_created_at_idx" ON "ClientTicketEvent"("ticket_id", "created_at");

ALTER TABLE "Order" ADD CONSTRAINT "Order_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "ClientTicket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Recce" ADD CONSTRAINT "Recce_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "ClientTicket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "ClientTicket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ClientTicket" ADD CONSTRAINT "ClientTicket_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClientTicket" ADD CONSTRAINT "ClientTicket_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClientTicket" ADD CONSTRAINT "ClientTicket_about_order_id_fkey" FOREIGN KEY ("about_order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ClientTicket" ADD CONSTRAINT "ClientTicket_csm_user_id_fkey" FOREIGN KEY ("csm_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ClientTicketPhoto" ADD CONSTRAINT "ClientTicketPhoto_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "ClientTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientTicketMessage" ADD CONSTRAINT "ClientTicketMessage_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "ClientTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientTicketMessage" ADD CONSTRAINT "ClientTicketMessage_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ClientTicketEvent" ADD CONSTRAINT "ClientTicketEvent_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "ClientTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientTicketEvent" ADD CONSTRAINT "ClientTicketEvent_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

