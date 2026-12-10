-- CCO quality review of a published audit report. One review per report
-- revision. Which reports are sampled is computed when the queue is read; only
-- the review itself is stored.
CREATE TABLE IF NOT EXISTS audit_report_qa_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  audit_id uuid NOT NULL,
  client_id uuid NOT NULL,
  version_no integer NOT NULL DEFAULT 1,
  citation_accuracy smallint NOT NULL CHECK (citation_accuracy BETWEEN 1 AND 5),
  evidence_clarity smallint NOT NULL CHECK (evidence_clarity BETWEEN 1 AND 5),
  brief_professionalism smallint NOT NULL CHECK (brief_professionalism BETWEEN 1 AND 5),
  -- Null when the audit had no AI drafts to override.
  ai_override_accuracy smallint CHECK (ai_override_accuracy IS NULL OR ai_override_accuracy BETWEEN 1 AND 5),
  verdict text NOT NULL CHECK (verdict IN ('BENCHMARK','COACHING_NOTE','RECALL_REQUESTED')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 4000),
  sample_reason text NOT NULL DEFAULT 'RANDOM',
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, version_no)
);
CREATE INDEX IF NOT EXISTS audit_report_qa_client ON audit_report_qa_reviews(client_id, reviewed_at DESC);
