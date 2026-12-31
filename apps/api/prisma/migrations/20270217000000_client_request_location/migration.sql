-- Recce and estimation requests from the client's login, and where the work is (owner, 2026-12-31).

ALTER TYPE "ClientTicketKind" ADD VALUE IF NOT EXISTS 'RECCE' BEFORE 'REPAIR';

ALTER TYPE "ClientTicketKind" ADD VALUE IF NOT EXISTS 'ESTIMATION' BEFORE 'REPAIR';

ALTER TABLE "ClientTicket" ADD COLUMN     "area_name" TEXT,
ADD COLUMN     "lat" DOUBLE PRECISION,
ADD COLUMN     "lng" DOUBLE PRECISION;
