-- CSM borrowing another CSM's client (owner, 2026-12-20): CSM 2 asks, the client's CSM (or an
-- admin) approves, and the approval lets CSM 2 open one order for that client.
CREATE TYPE "ClientAccessStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'USED', 'CANCELLED');

CREATE TABLE "ClientAccessRequest" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "requester_id" INTEGER NOT NULL,
    "owner_id" INTEGER,
    "status" "ClientAccessStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "used_order_id" INTEGER,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientAccessRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ClientAccessRequest_requester_id_status_idx" ON "ClientAccessRequest"("requester_id", "status");
CREATE INDEX "ClientAccessRequest_owner_id_status_idx" ON "ClientAccessRequest"("owner_id", "status");
CREATE INDEX "ClientAccessRequest_client_id_idx" ON "ClientAccessRequest"("client_id");

ALTER TABLE "ClientAccessRequest" ADD CONSTRAINT "ClientAccessRequest_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientAccessRequest" ADD CONSTRAINT "ClientAccessRequest_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientAccessRequest" ADD CONSTRAINT "ClientAccessRequest_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ClientAccessRequest" ADD CONSTRAINT "ClientAccessRequest_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ClientAccessRequest" ADD CONSTRAINT "ClientAccessRequest_used_order_id_fkey" FOREIGN KEY ("used_order_id") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
