-- Approval permissions (owner, 2026-12-27): which requests a person may approve, set by the super
-- admin in Master Library > Permission. A row is stored only where a person differs from the
-- default; the Operations Head approves the main kinds without one.
CREATE TABLE "ApprovalPermission" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "updated_by" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ApprovalPermission_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ApprovalPermission_user_id_kind_key" ON "ApprovalPermission"("user_id", "kind");
CREATE INDEX "ApprovalPermission_kind_idx" ON "ApprovalPermission"("kind");
ALTER TABLE "ApprovalPermission" ADD CONSTRAINT "ApprovalPermission_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ApprovalPermission" ADD CONSTRAINT "ApprovalPermission_updated_by_fkey"
    FOREIGN KEY ("updated_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A WhatsApp message to an approver opens the request on their own page: "approvals/adjustment/12".
ALTER TABLE "WhatsAppMessage" DROP CONSTRAINT "WhatsAppMessage_link_check";
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_link_check"
    CHECK ("link" IS NULL OR "link" ~ '^[a-z]+(/[0-9]+){1,2}$' OR "link" ~ '^approvals(/[a-z_]+/[0-9]+)?$');
