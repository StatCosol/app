-- AI scrutiny drafts for statutory checklist points. One row per point: the
-- latest draft, or the reason the last attempt failed. A draft is never an
-- answer; the auditor's saved decision stays in audit_entry_answers.
-- source_token names the document or artifact the draft was written from, so a
-- draft about a replaced file is recognised as out of date.
CREATE TABLE IF NOT EXISTS audit_entry_ai_drafts (
  audit_id uuid NOT NULL REFERENCES audit_entry_sessions(audit_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('QUEUED','READY','FAILED')),
  origin text NOT NULL DEFAULT 'MANUAL' CHECK (origin IN ('MANUAL','UPLOAD','BULK')),
  source_token text NOT NULL DEFAULT '',
  source_file varchar(200),
  suggested_status text CHECK (suggested_status IS NULL OR suggested_status IN ('COMPLIED','NON_COMPLIED','NOT_APPLICABLE')),
  suggested_answer text NOT NULL DEFAULT '',
  suggested_remarks text NOT NULL DEFAULT '',
  document_feedback text NOT NULL DEFAULT '',
  confidence text CHECK (confidence IS NULL OR confidence IN ('HIGH','MEDIUM','LOW')),
  limitation text NOT NULL DEFAULT '',
  failure_code text,
  failure_reason text NOT NULL DEFAULT '',
  model text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (audit_id,item_id)
);
