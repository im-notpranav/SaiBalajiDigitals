-- A line item may have several default machines (owner, 2026-12-25). Its new order lines wait on
-- every one of them and are produced once each has finished. Rows are kept only for line items on
-- more than one machine; Media.default_machine_id stays the main one. Existing lines do not change.

CREATE TABLE "MediaMachine" (
    "media_id" INTEGER NOT NULL,
    "machine_id" INTEGER NOT NULL,
    CONSTRAINT "MediaMachine_pkey" PRIMARY KEY ("media_id", "machine_id")
);
CREATE INDEX "MediaMachine_machine_id_idx" ON "MediaMachine"("machine_id");
ALTER TABLE "MediaMachine" ADD CONSTRAINT "MediaMachine_media_id_fkey"
    FOREIGN KEY ("media_id") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MediaMachine" ADD CONSTRAINT "MediaMachine_machine_id_fkey"
    FOREIGN KEY ("machine_id") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A new line, or a line whose line item changes, takes the line item's default machine unless one
-- was given. With several default machines it is the main one, or the first in use when the main
-- one is switched off. Correcting or merging a name (app.renaming_names) is not a change of line
-- item, so those lines keep the machines they have.
CREATE OR REPLACE FUNCTION order_item_default_machine() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.machine_id IS NULL)
     OR (TG_OP = 'UPDATE' AND NEW.media IS DISTINCT FROM OLD.media AND NEW.machine_id IS NOT DISTINCT FROM OLD.machine_id
         AND COALESCE(current_setting('app.renaming_names', true), '') <> 'on') THEN
    SELECT COALESCE(
             (SELECT mm.machine_id FROM "MediaMachine" mm JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active
               WHERE mm.media_id = m.id
               ORDER BY (mm.machine_id = m.default_machine_id) DESC NULLS LAST, mm.machine_id LIMIT 1),
             m.default_machine_id)
      INTO NEW.machine_id
      FROM "Media" m WHERE lower(m.name) = lower(NEW.media) LIMIT 1;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE COALESCE(NEW.machine_assigned_at, now() AT TIME ZONE 'UTC') END;
  ELSIF NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE now() AT TIME ZONE 'UTC' END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A line whose line item has several default machines waits on each of them. Work that has begun,
-- or is finished, is left alone. The name sorts after order_item_drop_stale_parts on purpose:
-- triggers run in name order, so old parts are cleared first.
CREATE OR REPLACE FUNCTION order_item_media_parts() RETURNS trigger AS $$
DECLARE
  ids INTEGER[];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.media IS NOT DISTINCT FROM OLD.media
     OR COALESCE(current_setting('app.renaming_names', true), '') = 'on') THEN
    RETURN NULL;
  END IF;
  IF NEW.machine_id IS NULL OR NEW.production_completed OR NEW.started_at IS NOT NULL OR NEW.installed_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM "OrderItemAssignment" a WHERE a.order_item_id = NEW.id)
     OR EXISTS (SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = NEW.id AND (p.started_at IS NOT NULL OR p.completed_at IS NOT NULL)) THEN
    RETURN NULL;
  END IF;
  DELETE FROM "OrderItemMachine" WHERE order_item_id = NEW.id;
  -- A line sent back waits for the Production Executive to pick its machines.
  IF NEW.returned_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(mm.machine_id) INTO ids
    FROM "Media" m
    JOIN "MediaMachine" mm ON mm.media_id = m.id
    JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active
   WHERE lower(m.name) = lower(NEW.media);
  IF cardinality(ids) > 1 AND NEW.machine_id = ANY (ids) THEN
    INSERT INTO "OrderItemMachine" ("order_item_id", "machine_id", "assigned_at")
    SELECT NEW.id, x, now() AT TIME ZONE 'UTC' FROM unnest(ids) AS x;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER order_item_media_parts
  AFTER INSERT OR UPDATE OF media ON "OrderItem"
  FOR EACH ROW EXECUTE FUNCTION order_item_media_parts();
