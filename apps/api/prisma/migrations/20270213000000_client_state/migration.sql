-- The client's state, picked from a list on the client form (owner, 2026-12-30). Older clients have none.
ALTER TABLE "Client" ADD COLUMN "state" TEXT;
