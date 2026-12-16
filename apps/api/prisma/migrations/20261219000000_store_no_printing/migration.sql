-- Direct install (owner, 2026-12-13): a store whose lines are fitted with no printing.
-- A field team can be booked on it before production, and its lines skip the printing queue.
ALTER TABLE "OrderStore" ADD COLUMN "no_printing" BOOLEAN NOT NULL DEFAULT false;
