-- Clients are numbered SBDC001 on; SBD001 stays an employee's (owner, 2026-12-25). A client keeps
-- its number and only the letters change. One whose SBDC code is already taken is left as it is.
UPDATE "Client" c
SET "code" = 'SBDC' || substring(c."code" from 4)
WHERE c."code" ~ '^SBD[0-9]+$'
  AND NOT EXISTS (SELECT 1 FROM "Client" o WHERE o."code" = 'SBDC' || substring(c."code" from 4));

-- The client asks for an order's bill from the client portal.
ALTER TABLE "Order" ADD COLUMN "client_bill_asked_at" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "client_bill_note" TEXT;
