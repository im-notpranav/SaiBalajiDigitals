-- Financial-year archive (owner, 2026-12-12): removing an old year deletes many rows at once.
-- A copy of each in the audit log would fill it, so a transaction that sets
-- app.skip_audit = 'on' is not logged row by row; it writes one summary row itself.
-- Everything else is unchanged from 20260726170000_audit_log_fix.
CREATE OR REPLACE FUNCTION fn_audit_row() RETURNS TRIGGER AS $$
DECLARE v_user_id INTEGER;
DECLARE v_user_name TEXT;
BEGIN
  IF current_setting('app.skip_audit', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_user_id := NULLIF(current_setting('app.current_user_id', true), '')::INTEGER;

  IF v_user_id IS NOT NULL THEN
    SELECT name INTO v_user_name FROM "User" WHERE id = v_user_id;
  END IF;

  IF (TG_OP = 'UPDATE') THEN
    INSERT INTO "AuditLog"("table_name", "record_id", "action", "changed_by", "user_name", "old_data", "new_data")
    VALUES (TG_TABLE_NAME, OLD.id, 'UPDATE', v_user_id, v_user_name, to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  ELSIF (TG_OP = 'DELETE') THEN
    INSERT INTO "AuditLog"("table_name", "record_id", "action", "changed_by", "user_name", "old_data", "new_data")
    VALUES (TG_TABLE_NAME, OLD.id, 'DELETE', v_user_id, v_user_name, to_jsonb(OLD), NULL);
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
