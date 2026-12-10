-- CRM queries on single points of a submitted statutory checklist. The
-- snapshot keeps the point as it stood when the query was raised, so a later
-- correction by the auditor can be shown as before and after.
CREATE TABLE IF NOT EXISTS audit_entry_point_queries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_id uuid NOT NULL REFERENCES audit_entry_sessions(audit_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  question text NOT NULL CHECK (length(trim(question)) BETWEEN 5 AND 2000),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ANSWERED','RESOLVED')),
  snapshot jsonb NOT NULL,
  raised_by uuid NOT NULL,
  raised_at timestamptz NOT NULL DEFAULT now(),
  reply text,
  replied_by uuid,
  replied_at timestamptz,
  resolved_by uuid,
  resolved_at timestamptz,
  resolution_note text
);
-- One query in progress per point.
CREATE UNIQUE INDEX IF NOT EXISTS audit_entry_point_query_active
  ON audit_entry_point_queries(audit_id, item_id) WHERE status <> 'RESOLVED';
CREATE INDEX IF NOT EXISTS audit_entry_point_query_audit
  ON audit_entry_point_queries(audit_id, raised_at);
