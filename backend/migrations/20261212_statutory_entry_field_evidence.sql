-- Field evidence for physical (onsite) statutory audits.
--
-- 1. The auditor's device says when and where an onsite artifact was captured.
--    These are the device's own values; uploaded_at stays the server's record.
ALTER TABLE audit_entry_evidence
  ADD COLUMN IF NOT EXISTS captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision,
  ADD COLUMN IF NOT EXISTS accuracy_m integer;

-- 2. Site check-ins: the auditor records being at the unit. One row per visit.
CREATE TABLE IF NOT EXISTS audit_entry_site_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_id uuid NOT NULL REFERENCES audit_entry_sessions(audit_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m integer,
  checked_in_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_entry_site_checkins_audit_idx
  ON audit_entry_site_checkins(audit_id, checked_in_at);

-- 3. One spoken note per point, recorded onsite. It supports the auditor's own
--    typed remarks and is never a substitute for them.
CREATE TABLE IF NOT EXISTS audit_entry_voice_notes (
  audit_id uuid NOT NULL REFERENCES audit_entry_sessions(audit_id) ON DELETE CASCADE,
  item_id text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('audio/webm','audio/ogg','audio/mp4')),
  content bytea NOT NULL CHECK (octet_length(content) <= 2097152),
  duration_s integer,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (audit_id,item_id)
);
