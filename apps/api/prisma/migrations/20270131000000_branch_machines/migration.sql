-- Branches, phase 3 (docs/planning/BRANCHES_PLAN.md): each branch has its own machines, and the same
-- line item goes to a different machine in each.

-- Two branches may each have an "Epson".
DROP INDEX "Machine_name_key";
CREATE UNIQUE INDEX "Machine_branch_id_name_key" ON "Machine"("branch_id", "name");

-- A new line, or a line whose line item changes, takes the default machine that its order's branch
-- has for the line item, unless one was given. With several there it is the main one, or the first in
-- use when the main one is switched off. A branch with no machine for it leaves the line without one,
-- waiting for the Production Executive: work never goes to another branch (owner, 2026-12-29).
-- Correcting or merging a name (app.renaming_names) is not a change of line item.
CREATE OR REPLACE FUNCTION order_item_default_machine() RETURNS trigger AS $$
DECLARE
  of_branch INTEGER;
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.machine_id IS NULL)
     OR (TG_OP = 'UPDATE' AND NEW.media IS DISTINCT FROM OLD.media AND NEW.machine_id IS NOT DISTINCT FROM OLD.machine_id
         AND COALESCE(current_setting('app.renaming_names', true), '') <> 'on') THEN
    of_branch := COALESCE((SELECT branch_id FROM "Order" WHERE id = NEW.order_id), (SELECT id FROM "Branch" WHERE is_default));
    NEW.machine_id := (
      SELECT k.id
        FROM "Media" m
        JOIN "Machine" k ON k.branch_id = of_branch
         AND (k.id = m.default_machine_id
              OR EXISTS (SELECT 1 FROM "MediaMachine" mm WHERE mm.media_id = m.id AND mm.machine_id = k.id))
       WHERE lower(m.name) = lower(NEW.media)
       ORDER BY k.is_active DESC, (k.id = m.default_machine_id) DESC NULLS LAST, k.id
       LIMIT 1);
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE COALESCE(NEW.machine_assigned_at, now() AT TIME ZONE 'UTC') END;
  ELSIF NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
    NEW.machine_assigned_at := CASE WHEN NEW.machine_id IS NULL THEN NULL ELSE now() AT TIME ZONE 'UTC' END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The parts of a line whose item has several default machines: those of the order's branch only.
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
   WHERE lower(m.name) = lower(NEW.media)
     AND k.branch_id = COALESCE((SELECT branch_id FROM "Order" WHERE id = NEW.order_id), (SELECT id FROM "Branch" WHERE is_default));
  IF cardinality(ids) > 1 AND NEW.machine_id = ANY (ids) THEN
    INSERT INTO "OrderItemMachine" ("order_item_id", "machine_id", "assigned_at")
    SELECT NEW.id, x, now() AT TIME ZONE 'UTC' FROM unnest(ids) AS x;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
