-- Add auditor artifact brief / description for Physical / Manual onsite audit evidence.
ALTER TABLE audit_entry_evidence
  ADD COLUMN IF NOT EXISTS artifact_brief text NOT NULL DEFAULT '';
