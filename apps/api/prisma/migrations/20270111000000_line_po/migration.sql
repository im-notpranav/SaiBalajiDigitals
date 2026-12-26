-- PO on each line item (owner, 2026-12-26). The admin ticks the clients that use it in the Master
-- Library; the two Samsung clients start ticked. It is never required.
ALTER TABLE "Client" ADD COLUMN "line_po" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OrderItem" ADD COLUMN "po_number" TEXT;

UPDATE "Client" SET "line_po" = true
WHERE lower(btrim("short_name")) IN ('samsung - cheil', 'samsung - one rx')
   OR lower(btrim("name")) IN ('cheil india private limited', 'one rx india private limited');
