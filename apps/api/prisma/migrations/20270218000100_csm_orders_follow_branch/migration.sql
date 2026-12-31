-- A CSM moved to another branch takes every order they made along, old and new (owner, 2026-12-31).
-- General expense numbers belong to no branch and stay. The order's field jobs go with it, but one still
-- open with a team of another branch stays with that team, who could not see it any more. A line nobody
-- has started takes the new branch's own machine, as a new line would; one with none there waits for
-- the Production Executive. Work begun or finished keeps the machine it was made on.
CREATE OR REPLACE FUNCTION move_csm_orders(person INTEGER, to_branch INTEGER) RETURNS void AS $$
DECLARE
  moved INTEGER[];
  waiting INTEGER[];
BEGIN
  WITH m AS (
    UPDATE "Order" SET branch_id = to_branch
     WHERE created_by = person AND NOT is_general AND branch_id IS DISTINCT FROM to_branch
    RETURNING id)
  SELECT array_agg(id) INTO moved FROM m;

  UPDATE "Recce" SET branch_id = to_branch WHERE created_by = person AND branch_id IS DISTINCT FROM to_branch;

  UPDATE "WorkJob" j SET branch_id = to_branch
   WHERE j.branch_id IS DISTINCT FROM to_branch
     AND (j.order_id = ANY (moved) OR (j.order_id IS NULL AND j.csm_user_id = person))
     AND NOT (j.status::text IN ('ASSIGNED', 'STARTED', 'HOLD')
              AND EXISTS (SELECT 1 FROM "WorkJobMember" w JOIN "User" u ON u.id = w.user_id
                           WHERE w.job_id = j.id AND u.branch_id IS DISTINCT FROM to_branch));

  SELECT array_agg(i.id) INTO waiting
    FROM "OrderItem" i
    JOIN "Order" o ON o.id = i.order_id
   WHERE i.order_id = ANY (moved)
     AND o.status::text NOT IN ('PaymentReceived', 'Completed')
     AND NOT i.production_completed AND i.started_at IS NULL AND i.installed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM "OrderItemAssignment" a WHERE a.order_item_id = i.id)
     AND NOT EXISTS (SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = i.id AND (p.started_at IS NOT NULL OR p.completed_at IS NOT NULL));

  DELETE FROM "OrderItemMachine" WHERE order_item_id = ANY (waiting);
  UPDATE "OrderItem" i SET machine_id = (
      SELECT k.id
        FROM "Media" m
        JOIN "Machine" k ON k.branch_id = to_branch AND NOT k.no_production
         AND (k.id = m.default_machine_id
              OR EXISTS (SELECT 1 FROM "MediaMachine" mm WHERE mm.media_id = m.id AND mm.machine_id = k.id))
       WHERE lower(m.name) = lower(i.media)
       ORDER BY k.is_active DESC, (k.id = m.default_machine_id) DESC NULLS LAST, k.id
       LIMIT 1)
   WHERE i.id = ANY (waiting);
  -- A line item with several machines there is shared between them. A line sent back waits instead.
  INSERT INTO "OrderItemMachine" ("order_item_id", "machine_id", "assigned_at")
  SELECT i.id, k.id, now() AT TIME ZONE 'UTC'
    FROM "OrderItem" i
    JOIN "Media" m ON lower(m.name) = lower(i.media)
    JOIN "MediaMachine" mm ON mm.media_id = m.id
    JOIN "Machine" k ON k.id = mm.machine_id AND k.is_active AND NOT k.no_production AND k.branch_id = to_branch
   WHERE i.id = ANY (waiting) AND i.returned_at IS NULL AND i.machine_id IS NOT NULL
     AND (SELECT count(*) FROM "MediaMachine" x JOIN "Machine" y ON y.id = x.machine_id
           WHERE x.media_id = m.id AND y.is_active AND NOT y.no_production AND y.branch_id = to_branch) > 1;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION user_moves_orders() RETURNS trigger AS $$
BEGIN
  PERFORM move_csm_orders(NEW.id, NEW.branch_id);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_moves_orders AFTER UPDATE OF role, extra_roles, branch_id ON "User" FOR EACH ROW
  WHEN (NEW.branch_id IS NOT NULL AND NEW.branch_id IS DISTINCT FROM OLD.branch_id
        AND (NEW.role::text = 'CSM' OR 'CSM' = ANY (NEW.extra_roles::text[])))
  EXECUTE FUNCTION user_moves_orders();

-- Everyone moved before this: their orders were left in the branch they came from.
DO $$
DECLARE
  who RECORD;
BEGIN
  FOR who IN
    SELECT DISTINCT u.id, u.branch_id
      FROM "User" u JOIN "Order" o ON o.created_by = u.id
     WHERE u.branch_id IS NOT NULL AND (u.role::text = 'CSM' OR 'CSM' = ANY (u.extra_roles::text[]))
       AND NOT o.is_general AND o.branch_id IS DISTINCT FROM u.branch_id
  LOOP
    PERFORM move_csm_orders(who.id, who.branch_id);
  END LOOP;
END;
$$;
