-- G-09 (milestone 9 step C): retention is the only way a log row is deleted.
-- The daily job (src/services/retention.ts) sets redaktionen.retention_before for its own transaction
-- (set_config(..., true)) and deletes rows created before it. Any other DELETE, every UPDATE and TRUNCATE
-- are still rejected. events has no foreign keys; trigger_polls and vault_usage also follow their foreign keys'
-- referential actions (ON DELETE CASCADE for a deleted trigger or person, SET NULL for a deleted bot).
CREATE OR REPLACE FUNCTION retention_allows_delete(created timestamptz) RETURNS boolean AS $$
DECLARE
  cutoff text := current_setting('redaktionen.retention_before', true);
BEGIN
  RETURN cutoff IS NOT NULL AND cutoff <> '' AND created < cutoff::timestamptz;
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION events_reject_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND retention_allows_delete(OLD.created_at) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'events is append-only (% rejected)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION log_reject_change() RETURNS trigger AS $$
BEGIN
  -- pg_trigger_depth() > 1: the change comes from a foreign key's referential action (CASCADE / SET NULL).
  IF pg_trigger_depth() > 1 AND TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  IF pg_trigger_depth() > 1 AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' AND retention_allows_delete(OLD.created_at) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER trigger_polls_no_update_delete
  BEFORE UPDATE OR DELETE ON trigger_polls
  FOR EACH ROW EXECUTE FUNCTION log_reject_change();
--> statement-breakpoint
CREATE TRIGGER trigger_polls_no_truncate
  BEFORE TRUNCATE ON trigger_polls
  FOR EACH STATEMENT EXECUTE FUNCTION log_reject_change();
--> statement-breakpoint
CREATE TRIGGER vault_usage_no_update_delete
  BEFORE UPDATE OR DELETE ON vault_usage
  FOR EACH ROW EXECUTE FUNCTION log_reject_change();
--> statement-breakpoint
CREATE TRIGGER vault_usage_no_truncate
  BEFORE TRUNCATE ON vault_usage
  FOR EACH STATEMENT EXECUTE FUNCTION log_reject_change();
