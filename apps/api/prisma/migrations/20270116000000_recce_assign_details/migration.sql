-- Recces given out by the office (owner, 2026-12-27): the date to do it by, the media to
-- measure, and the details as they were given, to show what the Paster corrected.

ALTER TABLE "Recce" ADD COLUMN "due_date" DATE;
ALTER TABLE "Recce" ADD COLUMN "planned_media" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Recce" ADD COLUMN "given" JSONB;
