-- Auditor AI co-pilot: one row per suggestion and the auditor's decision on it.
-- Quality tracking only; the audit's answers stay in the checklist/observation/report tables.
-- Mirrored by the boot patch in src/main.ts (AUDIT_COPILOT_SUGGESTIONS_DDL).
CREATE TABLE IF NOT EXISTS audit_copilot_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_id uuid NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  item_id uuid REFERENCES audit_checklist_items(id) ON DELETE SET NULL,
  kind varchar(20) NOT NULL CHECK (kind IN ('CHECKLIST','OBSERVATION','SUMMARY')),
  verdict varchar(30),
  suggestion jsonb NOT NULL,
  model varchar(120) NOT NULL,
  source varchar(30) NOT NULL,
  evidence_revision integer,
  outcome varchar(20) NOT NULL DEFAULT 'PENDING'
    CHECK (outcome IN ('PENDING','ACCEPTED','EDITED','REJECTED','SUPERSEDED')),
  final jsonb,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_audit_copilot_scope ON audit_copilot_suggestions(audit_id, kind, outcome);
CREATE INDEX IF NOT EXISTS idx_audit_copilot_decided ON audit_copilot_suggestions(decided_at) WHERE decided_at IS NOT NULL;
