-- Cross-register AI check for a statutory audit: the documents of one audit
-- compared with each other (muster roll against wage register against PF
-- challan) for figures that contradict. One row per audit: the latest run, or
-- the reason it failed. A finding is a lead for the auditor to verify; it never
-- changes an answer by itself.
-- source_token names the set of documents that was compared, so a result about
-- a set that has since changed is recognised as out of date.
CREATE TABLE IF NOT EXISTS audit_entry_cross_checks (
  audit_id uuid PRIMARY KEY REFERENCES audit_entry_sessions(audit_id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('QUEUED','READY','FAILED')),
  source_token text NOT NULL DEFAULT '',
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary text NOT NULL DEFAULT '',
  failure_reason text NOT NULL DEFAULT '',
  model text,
  requested_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
