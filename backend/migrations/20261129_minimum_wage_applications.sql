-- Additive only: no backfill, no salary/attendance/payroll changes.
CREATE TABLE IF NOT EXISTS minimum_wage_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_rate_id uuid NOT NULL,
  snapshot jsonb NOT NULL,
  snapshot_hash text NOT NULL,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_rate_id, snapshot_hash)
);
CREATE TABLE IF NOT EXISTS minimum_wage_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  branch_id uuid REFERENCES client_branches(id),
  publication_id uuid NOT NULL REFERENCES minimum_wage_publications(id),
  effective_from date NOT NULL,
  reason text NOT NULL CHECK(length(trim(reason)) >= 8),
  applied_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_minimum_wage_application
  ON minimum_wage_applications(client_id, COALESCE(branch_id,'00000000-0000-0000-0000-000000000000'::uuid), publication_id, effective_from);
CREATE INDEX IF NOT EXISTS idx_minimum_wage_application_lookup
  ON minimum_wage_applications(client_id, branch_id, effective_from DESC);
-- Published snapshots and application history are immutable; revisions are new rows.
CREATE OR REPLACE FUNCTION protect_minimum_wage_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Published wage snapshots and application history are immutable';
END;
$$;
DROP TRIGGER IF EXISTS minimum_wage_publication_immutable ON minimum_wage_publications;
CREATE TRIGGER minimum_wage_publication_immutable BEFORE UPDATE OR DELETE ON minimum_wage_publications
  FOR EACH ROW EXECUTE FUNCTION protect_minimum_wage_history();
DROP TRIGGER IF EXISTS minimum_wage_application_immutable ON minimum_wage_applications;
CREATE TRIGGER minimum_wage_application_immutable BEFORE UPDATE OR DELETE ON minimum_wage_applications
  FOR EACH ROW EXECUTE FUNCTION protect_minimum_wage_history();
