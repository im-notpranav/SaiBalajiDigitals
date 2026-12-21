BEGIN;
ALTER TABLE "User" ADD COLUMN "can_manage_client_logins" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Client" ADD COLUMN "backup_finance" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "backup_conversion" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Order" ADD COLUMN "client_id" INTEGER REFERENCES "Client"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD COLUMN "advance_limit" DECIMAL(10,2) NOT NULL DEFAULT 0,
 ADD COLUMN "advance_approved_by" INTEGER, ADD COLUMN "cash_review_at" TIMESTAMP(3), ADD COLUMN "cash_reviewed_by" INTEGER;
CREATE INDEX "Order_client_id_idx" ON "Order"(client_id);
-- Ambiguous or missing names stay out of the external portal pending review.
WITH matches AS (
 SELECT lower(btrim(name)) AS key, min(id) AS client_id FROM "Client"
 WHERE btrim(name) <> '' GROUP BY lower(btrim(name)) HAVING count(*) = 1
)
UPDATE "Order" o SET client_id=m.client_id FROM matches m WHERE lower(btrim(o.client_name))=m.key;
-- Existing open cash orders with manual bills need Accounts review, not a duplicate bill.
UPDATE "Order" o SET cash_review_at = CURRENT_TIMESTAMP
WHERE o.status NOT IN ('Completed','PaymentReceived') AND o.merged_into_id IS NULL
  AND EXISTS (SELECT 1 FROM "Client" c WHERE c.id = o.client_id AND c.is_cash)
  AND EXISTS (SELECT 1 FROM "Invoice" i WHERE i.order_id = o.id AND NOT i.is_cash)
  AND EXISTS (SELECT 1 FROM "OrderStore" s WHERE s.order_id = o.id AND s.installed_at IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "OrderStore" s WHERE s.order_id = o.id AND s.installed_at IS NULL);
ALTER TABLE "OrderItemAssignment" ADD COLUMN confirmed_by INTEGER, ADD COLUMN confirmation_reason TEXT;
ALTER TABLE "FuelFill" ADD COLUMN substitution_reason TEXT;
CREATE TABLE "JobRemark" (
 id SERIAL PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES "WorkJob"(id) ON DELETE CASCADE ON UPDATE CASCADE,
 author_id INTEGER NOT NULL, author_name TEXT NOT NULL, author_role "Role" NOT NULL, body TEXT NOT NULL,
 created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "JobRemark_job_id_id_idx" ON "JobRemark"(job_id,id);
COMMIT;
